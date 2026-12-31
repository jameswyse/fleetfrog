package dev.fleetfrog.app

import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class RequestTest {
    private class SlowHub : HttpURLConnection(URL("http://127.0.0.1/")) {
        val reading = CompletableDeferred<Unit>()
        val closed = CountDownLatch(1)
        override fun connect() {}
        override fun disconnect() = closed.countDown()
        override fun usingProxy() = false

        fun read(): String {
            reading.complete(Unit)
            closed.await(5, TimeUnit.SECONDS)
            return "late"
        }
    }

    @Test fun deadlineClosesAStalledRead() = runBlocking {
        val hub = SlowHub()
        val result = runCatching { hub.exchange(200) { hub.read() } }
        assertTrue(result.exceptionOrNull() is SocketTimeoutException)
        assertTrue(hub.closed.await(2, TimeUnit.SECONDS))
    }

    @Test fun leavingThePageClosesTheRequest() = runBlocking {
        val hub = SlowHub()
        val request = launch { hub.exchange { hub.read() } }
        withTimeout(2000) { hub.reading.await() }
        withTimeout(2000) { request.cancelAndJoin() }
        assertTrue(hub.closed.await(2, TimeUnit.SECONDS))
    }

    @Test fun invalidReplyFailsAndTheNextReadCanSucceed() = runBlocking {
        val invalid = SlowHub()
        val result = runCatching { invalid.exchange { "bad".toInt() } }
        assertTrue(result.exceptionOrNull() is NumberFormatException)
        assertTrue(invalid.closed.await(2, TimeUnit.SECONDS))
        assertEquals(100, SlowHub().exchange { 100 })
    }
}
