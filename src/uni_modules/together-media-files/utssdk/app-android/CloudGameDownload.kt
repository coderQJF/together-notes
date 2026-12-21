package uts.sdk.modules.togetherMediaFiles

import java.io.EOFException
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/** Called on the file worker. A partial file belongs to one immutable catalog digest. */
internal object CloudGameDownload {
    const val MIN_SIZE = 64 * 1024
    const val MAX_SIZE = 64 * 1024 * 1024
    private const val BUFFER_SIZE = 32 * 1024
    private const val NO_SPACE = "无法保存游戏，请检查手机存储空间"
    private const val CHANGED = "游戏文件已更新，请刷新游戏库"

    fun fetch(
        dir: File, endpoint: URL, token: String, size: Long, digest: String,
        progress: (Long) -> Unit
    ): File {
        val sha = digest.lowercase()
        require(size in MIN_SIZE.toLong()..MAX_SIZE.toLong() && sha.matches(Regex("[a-f0-9]{64}"))) {
            "游戏文件信息不完整，请刷新游戏库"
        }
        require(token.isNotBlank()) { "登录已失效，请重新登录" }
        check(dir.isDirectory || dir.mkdirs()) { NO_SPACE }
        val target = File(dir, "cloud-$sha.gba")
        // Covers process death or an index write failure after the atomic rename.
        if (target.length() == size && matchesDigest(target, sha)) return target
        val part = File(dir, "cloud-$sha.part")
        if (part.length() > size) check(part.delete()) { NO_SPACE }
        var failures = 0
        while (part.length() < size) {
            val start = part.length()
            progress(start)
            check(dir.usableSpace >= size - start) { NO_SPACE }
            try {
                transfer(endpoint, token, part, size, sha, progress)
            } catch (e: IOException) {
                // Only network I/O is retried. A healthy slow transfer has no total deadline.
                if (++failures >= 3) throw IOException("网络中断，已保留下载进度", e)
                Thread.sleep(500L * failures)
            }
        }
        if (part.length() != size || !matchesDigest(part, sha)) {
            check(part.delete()) { NO_SPACE }
            throw IllegalArgumentException("文件校验失败，请重新下载")
        }
        check(part.renameTo(target)) { NO_SPACE }
        return target
    }

    private fun transfer(
        endpoint: URL, token: String, part: File, total: Long, sha: String,
        progress: (Long) -> Unit
    ) {
        var offset = part.length()
        val connection = endpoint.openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 45_000
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setRequestProperty("Accept-Encoding", "identity")
            if (offset > 0L) {
                connection.setRequestProperty("Range", "bytes=$offset-")
                connection.setRequestProperty("If-Range", "\"$sha\"")
            }
            when (val code = connection.responseCode) {
                200 -> offset = 0L // A proxy may ignore Range. Never append a full response.
                206 -> require(connection.getHeaderField("Content-Range") == "bytes $offset-${total - 1}/$total") { CHANGED }
                401, 403 -> throw IllegalArgumentException("登录已失效，请重新登录")
                404 -> throw IllegalArgumentException("游戏已下架，请刷新游戏库")
                408, 429, in 500..599 -> throw IOException("HTTP $code")
                else -> throw IllegalArgumentException("游戏下载失败（$code）")
            }
            val length = connection.contentLength
            require(length == -1 || length.toLong() == total - offset) { CHANGED }
            val etag = connection.getHeaderField("ETag")
            require(etag == null || etag == "\"$sha\"") { CHANGED }
            val buffer = ByteArray(BUFFER_SIZE)
            connection.inputStream.use { input ->
                localWrite { FileOutputStream(part, offset > 0L) }.use { output ->
                    while (offset < total) {
                        val count = input.read(buffer, 0, minOf(buffer.size.toLong(), total - offset).toInt())
                        if (count <= 0) throw EOFException()
                        localWrite { output.write(buffer, 0, count) }
                        offset += count
                        progress(offset)
                    }
                }
            }
        } finally {
            connection.disconnect()
        }
    }

    private inline fun <T> localWrite(block: () -> T): T =
        try { block() } catch (e: IOException) { throw IllegalStateException(NO_SPACE, e) }

    private fun matchesDigest(file: File, sha: String): Boolean {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(BUFFER_SIZE)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) } == sha
    }
}
