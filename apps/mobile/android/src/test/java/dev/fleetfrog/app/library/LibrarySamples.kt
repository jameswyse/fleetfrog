package dev.fleetfrog.app.library

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

const val sampleId = "00000000-0000-4000-8000-00000000000a"

fun entryJson(id: String = sampleId, kind: String = "document", keepTogether: Boolean? = null) = JSONObject()
    .put("id", id).put("name", "Coast").put("path", JSONArray(listOf("Tidebook"))).put("pinned", false)
    .put("changedAt", "2026-12-01T11:00:00.000Z")
    .put("folder", keepTogether?.let { JSONObject().put("keepTogether", it).put("files", 2) } ?: JSONObject.NULL)
    .put("contents", JSONObject().put("version", 3).put("kind", kind).put("missing", false)
        .put("lead", JSONObject().put("path", "Coast maps/one #1.png").put("size", 20).put("mediaType", "image/png")))
    .put("previewUrl", JSONObject.NULL)

fun fileJson(path: String, text: String = path, type: String = "text/plain") = JSONObject()
    .put("path", path).put("size", text.toByteArray().size).put("mediaType", type)
    .put("sha256", hex(MessageDigest.getInstance("SHA-256").digest(text.toByteArray())))
    .put("missing", false).put("deleted", false).put("url", "/mobile/v1/library/items/$sampleId/3/contents/$path")

fun itemJson(files: List<JSONObject>, lead: String? = null, kind: String = "document") = JSONObject()
    .put("entry", entryJson(kind = kind)).put("version", 3).put("lead", lead ?: JSONObject.NULL).put("files", JSONArray(files))

fun itemFiles(texts: Map<String, String>, directory: java.io.File, type: (String) -> String) =
    ItemFiles(texts.map { LibraryFile(fileJson(it.key, it.value, type(it.key))) }, directory) { file, place -> place.writeText(texts.getValue(file.path)) }
