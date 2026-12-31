package dev.fleetfrog.app

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class ConnectionTest {
    @Test fun storedOriginsUseTheSamePolicyAsSignIn() {
        assertEquals("https://example.org", hubOrigin("example.org:443"))
        assertThrows(HubProblem::class.java) { hubOrigin("http://example.org") }
        val demo = "http://10.0.2.2:57420"
        if (BuildConfig.DEBUG) assertEquals(demo, hubOrigin(demo))
        else assertThrows(HubProblem::class.java) { hubOrigin(demo) }
    }

    @Test fun signInSurvivesInterruptionDuringFirstRead() = runBlocking {
        var saved = false
        prepareSignIn({ saved = true }, { fail("Unexpected revocation") }) { assertTrue(saved) }
    }

    @Test fun failedStorageRevokesTheUnsavedSession() = runBlocking {
        var revoked = false
        val failure = IllegalStateException()
        val result = runCatching {
            prepareSignIn({ throw failure }, { revoked = true }) { fail("Unexpected read") }
        }
        assertSame(failure, result.exceptionOrNull())
        assertTrue(revoked)
    }

    @Test fun incompletePullRequestsRemainVisible() {
        assertEquals("Some pull requests may be missing.", pullNotice(true, false))
        assertEquals("Couldn't check all pull requests.", pullNotice(true, true))
        assertNull(pullNotice(false, false))
        assertNull(pullNotice(false, true))
    }
}
