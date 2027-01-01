package dev.fleetfrog.app.library

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SiteFilesTest {
    @get:Rule val folder = TemporaryFolder()

    private val texts = mapOf("index.html" to "Home", "walk/index.html" to "Walk", "maps/start #1 %+.html" to "Map",
        "clip.mp4" to "0123456789", "list.mp4" to "\n#EXTM3U\n")

    private fun site(drawing: String? = null) = SiteFiles(itemFiles(texts, folder.root) { if (it.endsWith("mp4")) "video/mp4" else "text/html" }, drawing)

    private fun SiteReply.text() = body.use { it.readBytes().decodeToString() }

    @Test fun listedFilesAndFolderPagesAreServed() {
        val site = site()
        val root = site.address.origin + "/"
        for ((path, text) in listOf("" to "Home", "index.html?a=1#b" to "Home", "walk/" to "Walk", "walk" to "Walk", "maps/start%20%231%20%25+.html" to "Map")) {
            val reply = site.reply("GET", root + path)
            assertEquals(path, 200, reply.status)
            assertEquals(text, reply.text())
            assertEquals(site.policy, reply.headers["Content-Security-Policy"])
        }
        assertEquals("Map", site.reply("GET", site.address.url("maps/start #1 %+.html")).text())
    }

    @Test fun folderLinksGainTheirSlashSoRelativeAddressesWork() {
        val site = site()
        val root = site.address.origin + "/"
        assertEquals(root + "walk/?a=1#b", site.folderAddress(root + "walk?a=1#b"))
        for (path in listOf("", "walk/", "walk/index.html", "index.html", "maps", "gone")) assertNull(path, site.folderAddress(root + path))
        assertNull(site.folderAddress("https://other.invalid/walk"))
    }

    @Test fun everythingElseIsRefused() {
        val site = site()
        val host = site.address.host
        val paths = listOf("../index.html", "walk/../../etc/hosts", "%2e%2e/index.html", "walk%2Findex.html", "walk%5Cindex.html",
            "secret.txt", "index.html%00", "/index.html", "list.mp4", "%zz")
        val others = listOf("https://other.invalid/index.html", "http://$host/index.html", "file:///etc/hosts", "content://x/index.html",
            "https://kit:frog@$host/index.html", "https://$host:444/index.html", "https://$host.example.test/index.html", "data:text/html,a")
        for (url in paths.map { site.address.origin + "/" + it } + others) assertEquals(url, 404, site.reply("GET", url).status)
        assertEquals(404, site.reply("POST", site.address.origin + "/index.html").status)
        for (url in others) assertFalse(url, site.address.contains(url))
    }

    @Test fun videosCanSeek() {
        val site = site()
        val reply = site.reply("GET", site.address.url("clip.mp4"), "bytes=2-4")
        assertEquals(206, reply.status)
        assertEquals("234", reply.text())
        assertEquals("bytes 2-4/10", reply.headers["Content-Range"])
        assertEquals(8L..9L, byteRange("bytes=8-", 10))
        assertEquals(2L..9L, byteRange("bytes=2-99", 10))
        for (range in listOf("bytes=10-", "bytes=5-2", "bytes=-3", "lines=1-2", null)) assertNull(range, byteRange(range, 10))
    }

    @Test fun drawingsAreWrappedAndClosedSitesServeNothingNew() {
        val site = site("maps/start #1 %+.html")
        assertTrue(site.reply("GET", site.address.origin + "/").text().contains("maps/start%20%231%20%25%2B.html"))
        site.close()
        assertEquals(404, site.reply("GET", site.address.url("index.html")).status)
    }
}
