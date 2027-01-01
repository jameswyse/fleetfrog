package dev.fleetfrog.app.library.organise

import org.json.JSONObject
import java.io.File
import java.io.IOException

class UnansweredChange(private val folder: File, signInKey: String) {
    private val place = File(folder, signInKey)

    @Synchronized fun read(): LibraryChange? = if (!place.isFile) null else
        runCatching { LibraryChange(JSONObject(place.readText())) }.getOrElse { place.delete(); null }

    @Synchronized fun keep(change: LibraryChange) {
        if (!folder.isDirectory && !folder.mkdirs() && !folder.isDirectory) throw IOException()
        val written = File(folder, place.name + ".new")
        try {
            written.outputStream().use {
                it.write(change.saved().toString().toByteArray())
                it.fd.sync()
            }
            if (!written.renameTo(place)) throw IOException()
        } finally {
            written.delete()
        }
    }

    @Synchronized fun forget(id: String) { if (read()?.id == id) place.delete() }

    companion object {
        fun keepOnly(folder: File, signInKeys: List<String>) {
            folder.listFiles().orEmpty().filter { it.name !in signInKeys }.forEach(File::delete)
        }
    }
}
