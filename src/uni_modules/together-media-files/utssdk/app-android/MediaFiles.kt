package uts.sdk.modules.togetherMediaFiles

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.URL
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import java.security.MessageDigest
import java.util.concurrent.Executors
import kotlin.concurrent.thread

internal object MediaFiles {
    private val main = Handler(Looper.getMainLooper())
    private const val MIN_ROM = CloudGameDownload.MIN_SIZE
    private const val MAX_ROM = CloudGameDownload.MAX_SIZE
    private const val DIRECTORY = "together-games"
    private val managedName = Regex("(cloud|local)-[a-f0-9]{64}\\.gba")
    // Serialize writes so two catalog entries with the same digest can share one file.
    private val downloads = Executors.newSingleThreadExecutor()

    private fun open(context: Context, path: String): InputStream {
        // File pickers can return a content URI or an absolute path.
        val uri = Uri.parse(path)
        return when (uri.scheme) {
            "content" -> context.contentResolver.openInputStream(uri) ?: error("文件不可读")
            "file" -> File(requireNotNull(uri.path)).inputStream()
            null -> File(path).also { require(it.isAbsolute) }.inputStream()
            else -> error("不支持的文件路径")
        }
    }

    private fun stream(
        context: Context, path: String, max: Int, seconds: Int,
        progress: (Number) -> Unit, append: (ByteArray, Int) -> Unit
    ): Int {
        val deadline = System.nanoTime() + seconds * 1_000_000_000L
        var total = 0
        var lastProgress = 0
        val buffer = ByteArray(32 * 1024)
        open(context, path).use { input ->
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                require(count > 0 && System.nanoTime() < deadline) { "文件读取超时，请下载到手机后重试" }
                require(count <= max - total) { if (max == MAX_ROM) "这个 GBA 文件超过 64MB" else "文件过大" }
                append(buffer, count)
                total += count
                if (total - lastProgress >= 512 * 1024) {
                    val bytes = total
                    main.post { progress(bytes) }
                    lastProgress = total
                }
            }
        }
        return total
    }

    fun readText(
        context: Context, path: String, progress: (Number, Boolean) -> Unit,
        complete: (String, String, Number) -> Unit
    ) {
        thread(name = "reader-text") {
            try {
                val out = ByteArrayOutputStream()
                val size = stream(context, path, Int.MAX_VALUE, 90, { progress(it, false) }) { buf, count ->
                    out.write(buf, 0, count)
                }
                require(size > 0) { "这个 TXT 文件是空的" }
                main.post { progress(size, true) }
                val bytes = out.toByteArray()
                val text = if (size >= 2 && (
                    (bytes[0] == 0xff.toByte() && bytes[1] == 0xfe.toByte()) ||
                    (bytes[0] == 0xfe.toByte() && bytes[1] == 0xff.toByte())
                )) {
                    String(bytes, Charsets.UTF_16)
                } else {
                    try {
                        Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
                    } catch (_: CharacterCodingException) {
                        String(bytes, Charset.forName("GB18030"))
                    }
                }
                main.post { complete("", text, size) }
            } catch (e: IllegalArgumentException) {
                main.post { complete(e.message ?: "无法读取文件", "", 0) }
            } catch (_: OutOfMemoryError) {
                main.post { complete("内存不足，请拆分 TXT 后重试", "", 0) }
            } catch (_: Exception) {
                main.post { complete("无法读取 TXT，请下载到手机后重试", "", 0) }
            }
        }
    }

    fun downloadGame(
        context: Context, url: String, token: String, expectedSize: Number, expectedSha: String,
        progress: (Number) -> Unit, complete: (String, String, Number, String) -> Unit
    ) {
        val dir = File(context.filesDir, DIRECTORY)
        downloads.execute {
            try {
                var last = -1L
                val size = expectedSize.toLong()
                val file = CloudGameDownload.fetch(dir, URL(url), token, size, expectedSha) { bytes ->
                    val percent = bytes * 100 / size
                    if (percent != last) {
                        last = percent
                        main.post { progress(percent.toInt()) }
                    }
                }
                main.post { complete("", file.absolutePath, file.length(), expectedSha.lowercase()) }
            } catch (error: Exception) {
                val message = when (error) {
                    is IllegalArgumentException, is IllegalStateException -> error.message
                    is java.io.IOException -> "下载中断，可继续下载"
                    else -> null
                }
                main.post { complete(message ?: "游戏下载失败", "", 0, "") }
            }
        }
    }

    fun saveGame(
        context: Context, path: String, expectedSize: Number, expectedSha: String, cloud: Boolean,
        progress: (Number) -> Unit, complete: (String, String, Number, String) -> Unit
    ) {
        thread(name = "store-game") {
            var pending: File? = null
            try {
                val dir = File(context.filesDir, DIRECTORY)
                check(dir.isDirectory || dir.mkdirs())
                val staged = File.createTempFile("rom-", ".tmp", dir)
                pending = staged
                val digest = MessageDigest.getInstance("SHA-256")
                val size = staged.outputStream().use { output ->
                    stream(context, path, MAX_ROM, 120, progress) { buf, count ->
                        digest.update(buf, 0, count)
                        output.write(buf, 0, count)
                    }
                }
                require(size >= MIN_ROM) { "这个文件太小，不像有效的 GBA 游戏文件" }
                require(staged.length() == size.toLong() && (expectedSize.toLong() <= 0 || expectedSize.toLong() == size.toLong())) {
                    "游戏文件大小不一致，请重试"
                }
                val sha = digest.digest().joinToString("") { "%02x".format(it) }
                require(expectedSha.isEmpty() || sha.equals(expectedSha, ignoreCase = true)) { "游戏文件校验失败，请重试" }
                // A distinct file per hash keeps the last working ROM until its new index is persisted.
                val prefix = if (cloud) "cloud" else "local"
                val target = File(dir, "$prefix-$sha.gba")
                check(staged.renameTo(target))
                main.post { complete("", target.absolutePath, size, sha) }
            } catch (e: IllegalArgumentException) {
                main.post { complete(e.message ?: "游戏文件校验失败", "", 0, "") }
            } catch (_: Exception) {
                main.post { complete("无法保存游戏，请检查文件和手机存储空间", "", 0, "") }
            } finally {
                pending?.delete()
            }
        }
    }

    fun matches(path: String, size: Number): Boolean = runCatching {
        val file = File(path)
        file.isFile && file.length() == size.toLong() && file.length() in MIN_ROM.toLong()..MAX_ROM.toLong()
    }.getOrDefault(false)

    fun remove(context: Context, path: String) {
        runCatching {
            val file = File(path).canonicalFile
            if (file.parentFile == File(context.filesDir, DIRECTORY).canonicalFile && managedName.matches(file.name)) {
                file.delete()
            }
        }
    }
}
