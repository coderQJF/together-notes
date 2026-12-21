package uts.sdk.modules.togetherMediaFiles

import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.net.URL
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList

fun main() {
    // Arbitrary bytes, generated locally. No application server or game assets.
    val bytes = ByteArray(4 * 1024 * 1024 + 173) { (it * 7 % 251).toByte() }
    val sha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    val dir = Files.createTempDirectory("notes-download-test-").toFile()
    val requests = CopyOnWriteArrayList<String>()
    val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    val cutoff = 311_103
    server.createContext("/") { exchange ->
        exchange.use {
            val range = it.requestHeaders.getFirst("Range") ?: ""
            val route = it.requestURI.path
            requests.add("$route $range")
            if (it.requestHeaders.getFirst("Authorization") != "Bearer test-token" || route == "/denied") {
                it.sendResponseHeaders(401, -1)
                return@use
            }
            if (route == "/offline") {
                it.sendResponseHeaders(503, -1)
                return@use
            }
            val offset = if (range.isEmpty() || route == "/ignore-range") 0 else range.substringAfter("bytes=").dropLast(1).toInt()
            if (offset > 0) {
                check(it.requestHeaders.getFirst("If-Range") == "\"$sha\"")
                val start = if (route == "/bad-range") offset - 1 else offset
                it.responseHeaders.add("Content-Range", "bytes $start-${bytes.lastIndex}/${bytes.size}")
            }
            it.responseHeaders.add("Connection", "close")
            it.responseHeaders.add("ETag", "\"$sha\"")
            it.sendResponseHeaders(if (offset > 0) 206 else 200, (bytes.size - offset).toLong())
            when {
                route == "/broken" && offset == 0 -> it.responseBody.write(bytes, 0, cutoff)
                route == "/corrupt" -> it.responseBody.write(ByteArray(bytes.size))
                else -> it.responseBody.write(bytes, offset, bytes.size - offset)
            }
        }
    }
    server.start()
    try {
        val part = File(dir, "cloud-$sha.part")
        val target = File(dir, "cloud-$sha.gba")
        val progress = mutableListOf<Long>()
        fun fetch(path: String, size: Long = bytes.size.toLong()) =
            CloudGameDownload.fetch(dir, URL("http://127.0.0.1:${server.address.port}/$path"), "test-token", size, sha) {
                progress.add(it)
            }

        check(fetch("broken").readBytes().contentEquals(bytes))
        check(requests == listOf("/broken ", "/broken bytes=$cutoff-"))
        check(progress.first() == 0L && progress.last() == bytes.size.toLong())
        check(progress.zipWithNext().all { (from, to) -> to >= from })
        check(!part.exists())
        check(fetch("cached") == target && requests.size == 2)
        check(target.delete())

        // A partial file from a previous process must survive retries and auth errors.
        part.writeBytes(bytes.copyOf(cutoff))
        check(runCatching { fetch("offline") }.isFailure)
        check(requests.count { it == "/offline bytes=$cutoff-" } == 3)
        check(runCatching { fetch("denied") }.exceptionOrNull()?.message?.contains("登录") == true)
        check(requests.count { it.startsWith("/denied") } == 1)
        check(runCatching { fetch("bad-range") }.isFailure)
        check(part.length() == cutoff.toLong() && !target.exists())
        check(fetch("resume").readBytes().contentEquals(bytes))
        check(requests.last() == "/resume bytes=$cutoff-")
        check(target.delete())

        part.writeBytes(bytes.copyOf(cutoff))
        check(fetch("ignore-range").readBytes().contentEquals(bytes))
        check(target.delete())
        check(runCatching { fetch("corrupt") }.exceptionOrNull()?.message?.contains("校验") == true)
        check(!target.exists() && !part.exists())
        check(runCatching { fetch("oversize", 64L * 1024 * 1024 + 1) }.isFailure)
        check(requests.none { it.startsWith("/oversize") })
        println("Cloud download passed: interruption, Range, retry, progress, authentication, cache and integrity")
    } finally {
        server.stop(0)
        dir.deleteRecursively()
    }
}
