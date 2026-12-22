package uts.sdk.modules.togetherMediaFiles

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.system.ErrnoException
import android.system.OsConstants
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executors

/** Publish one private download without reading the user's photo library. */
internal object AlbumJpeg {
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private const val MAX_BYTES = 100L * 1024 * 1024
    private const val INVALID = "图片缓存已失效，请重新打开对话加载原图"

    fun save(context: Context, path: String, complete: (String) -> Unit) {
        if (Build.VERSION.SDK_INT < 29) {
            // Only these versions require the album API's legacy write permission.
            complete("legacy")
            return
        }
        worker.execute {
            val error = try {
                publish(context, path)
                ""
            } catch (_: SecurityException) {
                "系统拒绝写入相册，请检查系统限制或相册设置后重试"
            } catch (_: IllegalArgumentException) {
                INVALID
            } catch (exception: Exception) {
                if (generateSequence<Throwable>(exception) { it.cause }.any {
                        it is ErrnoException && it.errno == OsConstants.ENOSPC ||
                            it.message?.contains("ENOSPC") == true
                    }) "手机存储空间不足，请腾出空间后重试"
                else "相册写入失败，请确认手机存储可用后重试"
            }
            main.post { complete(error) }
        }
    }

    @android.annotation.TargetApi(29)
    private fun publish(context: Context, path: String) {
        val uri = Uri.parse(path)
        require(uri.scheme == null || uri.scheme == "file")
        val file = File(if (uri.scheme == null) path else requireNotNull(uri.path)).canonicalFile
        val roots = listOfNotNull(context.cacheDir, context.filesDir, context.externalCacheDir,
            context.getExternalFilesDir(null))
        require(roots.any { file.startsWith(it.canonicalFile) } && file.isFile)
        val size = file.length()
        require(size in 3..MAX_BYTES)
        val resolver = context.contentResolver
        val metadata = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, "小记-" + UUID.randomUUID() + ".jpg")
            put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/小记")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        file.inputStream().buffered().use { input ->
            input.mark(3)
            require(input.read() == 0xff && input.read() == 0xd8 && input.read() == 0xff)
            input.reset()
            val output = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, metadata)
                ?: throw IOException("Cannot create album item")
            try {
                // Preserve the original 4K JPEG. Publish only after the stream closes successfully.
                val bytes = resolver.openOutputStream(output, "w")?.use { input.copyTo(it, 64 * 1024) }
                if (bytes != size) throw IOException("Incomplete JPEG")
                val ready = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
                if (resolver.update(output, ready, null, null) != 1) throw IOException("Cannot publish JPEG")
            } catch (exception: Exception) {
                runCatching { resolver.delete(output, null, null) }
                throw exception
            }
        }
    }
}
