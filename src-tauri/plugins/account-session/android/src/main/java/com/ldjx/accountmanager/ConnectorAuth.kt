package com.ldjx.accountmanager

import android.net.Uri

/** 给 Muse 连别的软件时的授权页：哪些网址能在一桌里打开。iPhone 的 ConnectorAuth.swift 是同一套规矩，要改一起改。 */
internal object ConnectorAuth {
    private val HOSTS = listOf(
        "pipedream.com", "composio.dev", "nango.dev", "merge.dev", "paragon.com", "smithery.ai",
        "login.microsoftonline.com", "login.live.com", "auth.atlassian.com", "api.notion.com",
        "accounts.spotify.com", "okta.com", "auth0.com", "duosecurity.com",
        "open.feishu.cn", "open.larksuite.com", "login.dingtalk.com",
    )
    private val WITH_CLIENT = setOf("redirect_uri", "response_type", "scope", "state", "request_uri", "code_challenge")

    private fun isPlainHttps(uri: Uri): Boolean =
        uri.isHierarchical && uri.scheme.equals("https", ignoreCase = true) && uri.userInfo == null && uri.port in setOf(-1, 443)

    fun isMuse(uri: Uri?): Boolean {
        if (uri == null || !isPlainHttps(uri)) return false
        val host = uri.host?.lowercase() ?: return false
        return host == "muse.ai" || host.endsWith(".muse.ai")
    }

    /** 看着像授权或登录的第一步。只有从 Muse 自己的页面过去时才会来问 */
    fun looksLikeSignIn(uri: Uri): Boolean {
        if (!isPlainHttps(uri)) return false
        val host = uri.host?.lowercase() ?: return false
        if (!host.contains(".")) return false
        val keys = runCatching { uri.queryParameterNames }.getOrNull().orEmpty()
        if ("client_id" in keys && keys.any { it in WITH_CLIENT }) return true
        if ("response_type" in keys && "redirect_uri" in keys) return true
        if ("SAMLRequest" in keys) return true
        val parts = uri.pathSegments.map { it.lowercase() }
        if (parts.any { it == "oauth" || it == "oauth2" || it == "authorize" }) return true
        if (host == "github.com" && parts.firstOrNull() == "apps" && "installations" in parts) return true
        return HOSTS.any { host == it || host.endsWith(".$it") }
    }

    /** 点了一个跟登录无关、又去别的网站的链接：不在授权窗口里开 */
    fun leaves(from: Uri?, to: Uri): Boolean {
        val a = site(from) ?: return true
        val b = site(to) ?: return true
        return a != b && !looksLikeSignIn(to)
    }

    private fun site(uri: Uri?): String? = uri?.host?.lowercase()?.split(".")?.takeLast(2)?.joinToString(".")
}
