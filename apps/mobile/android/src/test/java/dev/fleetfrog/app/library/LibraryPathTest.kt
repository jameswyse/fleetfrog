package dev.fleetfrog.app.library

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class LibraryPathTest {
    private val path = LibraryPath().apply { open(LibraryEntry(entryJson())) }

    @Test fun anOlderVersionOpensBesideTheLatest() {
        val latest = path.item
        path.showVersions()
        assertSame(latest, path.item)
        path.open(2)
        assertEquals(sampleId, path.item?.id)
        assertEquals(2, path.item?.older)
        assertEquals("Coast", path.title)
        assertNull(latest?.older)
        path.back()
        assertEquals("Versions", path.title)
        assertSame(latest, path.item)
    }

    @Test fun pagesInsideAnOlderVersionStayInIt() {
        path.showVersions()
        path.open(2)
        path.showContents()
        path.open(LibraryFile(fileJson("one.txt")))
        assertEquals(2, path.item?.older)
        path.showVersions()
        assertEquals(LibraryStepKind.Versions, path.step?.kind)
        assertEquals(2, path.depth)
        path.open(2)
        path.viewLatest()
        assertEquals(LibraryStepKind.Item, path.step?.kind)
        assertNull(path.item?.older)
        assertEquals(1, path.depth)
    }

    @Test fun anOlderVersionIsReadAgainWhenReopened() {
        path.showVersions()
        path.open(2)
        val first = path.item
        path.back()
        path.open(2)
        assertNotSame(first, path.item)
    }

    @Test fun anOlderVersionSurvivesRestoringTheApp() {
        path.showVersions()
        path.open(2)
        val restored = LibraryPath(path.saved())
        assertEquals(sampleId, restored.item?.id)
        assertEquals(2, restored.item?.older)
        restored.viewLatest()
        assertNull(restored.item?.older)
    }

    @Test fun leavingAnItemLeavesItsOlderVersions() {
        path.showVersions()
        path.open(2)
        path.leave(sampleId)
        assertNull(path.step)
    }
}
