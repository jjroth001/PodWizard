package org.caster.playercore

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

internal const val USER_AGENT = "PodWizard/1.0 (Android; open-source podcast player)"

private val MULTI_TENANT_HOSTS = setOf(
  "libsyn.com",
  "podbean.com",
  "substack.com",
  "cloudfront.net",
  "amazonaws.com",
  "megaphone.fm",
  "simplecast.com",
  "buzzsprout.com",
  "transistor.fm",
  "captivate.fm",
  "spreaker.com",
  "anchor.fm",
  "github.io",
  "patreon.com",
  "supercast.com",
  "memberfulcontent.com",
)

private val TWO_LEVEL_TLDS = setOf(
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "net.uk",
  "com.au", "net.au", "org.au", "edu.au",
  "co.nz", "org.nz", "net.nz",
  "co.jp", "ne.jp", "or.jp",
  "com.br", "org.br", "net.br",
  "co.za", "org.za",
  "co.in", "org.in", "net.in", "gov.in",
  "co.kr", "com.mx", "com.cn", "com.tw", "com.hk", "com.sg",
)

private fun registrableDomain(host: String): String? {
  if (host.contains(':') || host.all { it.isDigit() || it == '.' }) return null
  val parts = host.split('.')
  if (parts.size < 2 || parts.any { it.isEmpty() }) return null
  val lastTwo = "${parts[parts.size - 2]}.${parts[parts.size - 1]}"
  if (lastTwo in TWO_LEVEL_TLDS) {
    if (parts.size < 3) return null
    return "${parts[parts.size - 3]}.$lastTwo"
  }
  return lastTwo
}

/**
 * Checks whether a redirect/enclosure URL [b] may receive credentials scoped to [a].
 * [b] must be HTTPS, and sibling subdomains only match on private custom domains (never on
 * shared multi-tenant podcast/CDN hosts).
 */
internal fun sameSite(a: String, b: String): Boolean {
  val parsedA = runCatching { URL(a) }.getOrNull() ?: return false
  val parsedB = runCatching { URL(b) }.getOrNull() ?: return false
  val protoA = parsedA.protocol.lowercase()
  if (protoA != "http" && protoA != "https") return false
  if (!parsedB.protocol.equals("https", ignoreCase = true)) return false
  val hostA = parsedA.host?.lowercase()?.trimEnd('.')?.takeIf { it.isNotEmpty() } ?: return false
  val hostB = parsedB.host?.lowercase()?.trimEnd('.')?.takeIf { it.isNotEmpty() } ?: return false
  if (hostA == hostB || hostB.endsWith(".$hostA")) return true
  val regA = registrableDomain(hostA) ?: return false
  val regB = registrableDomain(hostB) ?: return false
  if (regA != regB) return false
  return regA !in MULTI_TENANT_HOSTS
}

/**
 * Sign-ins for private feeds, by host, handed over by the app (kept in memory only; the app
 * holds them in encrypted storage). Only ever sent over HTTPS to the host they were given for.
 */
internal object HostAuth {
  private val byHost = ConcurrentHashMap<String, String>()

  fun put(host: String, authorization: String) {
    byHost[host.lowercase()] = authorization
  }

  fun remove(host: String) {
    byHost.remove(host.lowercase())
  }

  fun clear() {
    byHost.clear()
  }

  fun forUrl(url: String): String? =
    runCatching {
      val parsed = URL(url)
      if (!parsed.protocol.equals("https", ignoreCase = true)) return null
      parsed.host?.lowercase()?.takeIf { it.isNotEmpty() }?.let { byHost[it] }
    }.getOrNull()
}

/** Reads an InputStream up to [maxBytes], throwing [IOException] if exceeded. */
internal fun readBytesCapped(input: InputStream, maxBytes: Int = 10 * 1024 * 1024): ByteArray {
  val out = ByteArrayOutputStream()
  val buf = ByteArray(16 * 1024)
  var total = 0
  while (true) {
    val n = input.read(buf)
    if (n < 0) break
    total += n
    if (total > maxBytes) throw IOException("Image too large")
    out.write(buf, 0, n)
  }
  return out.toByteArray()
}

/**
 * Opens a GET connection, following redirects by hand: podcast hosts and tracking prefixes
 * chain several, sometimes from https to http, which HttpURLConnection won't follow itself.
 */
internal fun openFollowingRedirects(
  url: String,
  headers: Map<String, String> = emptyMap(),
  maxRedirects: Int = 10,
  scopedAuthUrl: String? = null,
  scopedAuth: String? = null,
): HttpURLConnection {
  var current = url
  repeat(maxRedirects + 1) {
    val parsed = URL(current)
    if (parsed.protocol.lowercase() !in setOf("http", "https")) {
      throw IOException("Unsupported protocol")
    }
    val connection = (parsed.openConnection() as HttpURLConnection).apply {
      instanceFollowRedirects = false
      connectTimeout = 15_000
      readTimeout = 30_000
      setRequestProperty("User-Agent", USER_AGENT)
      headers.forEach { (k, v) -> setRequestProperty(k, v) }
      if (parsed.protocol.equals("https", ignoreCase = true)) {
        val auth =
          (if (scopedAuth != null && scopedAuthUrl != null && sameSite(scopedAuthUrl, current)) scopedAuth else null)
            ?: HostAuth.forUrl(current)
        auth?.let { setRequestProperty("Authorization", it) }
      }
    }
    try {
      val code = connection.responseCode
      if (code in 300..399 && code != 304) {
        val location = connection.getHeaderField("Location")
        connection.disconnect()
        if (location == null) throw IOException("Redirect without a location")
        current = URL(parsed, location).toString()
        return@repeat
      }
      return connection
    } catch (t: Throwable) {
      connection.disconnect()
      throw t
    }
  }
  throw IOException("Too many redirects")
}

/**
 * Resolves redirects for a streaming URL up front so Media3's data source receives the final
 * destination and any matching HTTPS [HostAuth] header.
 */
internal fun resolveStreamingUrl(url: String, maxRedirects: Int = 10): Pair<String, String?> {
  return try {
    var current = url
    for (hop in 0..maxRedirects) {
      val parsed = URL(current)
      if (parsed.protocol.lowercase() !in setOf("http", "https")) {
        throw IOException("Unsupported protocol")
      }
      val connection = (parsed.openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        requestMethod = "GET"
        connectTimeout = 10_000
        readTimeout = 10_000
        setRequestProperty("User-Agent", USER_AGENT)
        setRequestProperty("Range", "bytes=0-0")
        if (parsed.protocol.equals("https", ignoreCase = true)) {
          HostAuth.forUrl(current)?.let { setRequestProperty("Authorization", it) }
        }
      }
      val code: Int
      val location: String?
      try {
        code = connection.responseCode
        location = if (code in 300..399 && code != 304) connection.getHeaderField("Location") else null
      } finally {
        connection.disconnect()
      }
      if (hop < maxRedirects && code in 300..399 && code != 304 && !location.isNullOrBlank()) {
        current = URL(parsed, location).toString()
        continue
      }
      return Pair(current, HostAuth.forUrl(current))
    }
    Pair(current, HostAuth.forUrl(current))
  } catch (_: Exception) {
    Pair(url, HostAuth.forUrl(url))
  }
}
