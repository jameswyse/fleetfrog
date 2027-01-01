package dev.fleetfrog.app.library

import android.graphics.pdf.PdfDocument
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class PdfPagesTest {
    private fun pages(width: Int, height: Int): Result<PdfPages> {
        val place = File.createTempFile("page", ".pdf", InstrumentationRegistry.getInstrumentation().targetContext.cacheDir)
        val document = PdfDocument()
        document.finishPage(document.startPage(PdfDocument.PageInfo.Builder(width, height, 1).create()))
        place.outputStream().use(document::writeTo)
        document.close()
        return runCatching { PdfPages(place) }.also { place.delete() }
    }

    @Test fun pagesKeepTheirShapeAndStopAfterClosing() {
        val pages = pages(200, 300).getOrThrow()
        val picture = requireNotNull(pages.page(0, 1000)).picture
        assertEquals(1000 to 1500, picture.width to picture.height)
        pages.close()
        assertNull(pages.page(0, 1000))
    }

    @Test fun pagesTooLongToLayOutAreRefused() {
        assertTrue(pages(10, 3000).isFailure)
        assertTrue(pages(3000, 10).isFailure)
    }
}
