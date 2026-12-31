package dev.fleetfrog.app

internal suspend fun <T> prepareSignIn(
    save: suspend () -> Unit,
    revoke: suspend () -> Unit,
    load: suspend () -> T,
): T {
    try {
        save()
    } catch (error: Exception) {
        revoke()
        throw error
    }
    return load()
}

internal fun pullNotice(partial: Boolean, empty: Boolean): String? =
    if (!partial) null else if (empty) "Couldn't check all pull requests." else "Some pull requests may be missing."
