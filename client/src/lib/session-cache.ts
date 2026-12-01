import type { QueryClient } from "@tanstack/react-query";

/** Cache key of the "who is signed in" query that AuthProvider watches. */
export const ME_KEY = ["auth", "me"];

/**
 * Sign-out / session-expired clean-up for the data cache.
 *
 * The "who is signed in" entry is set to null in place, never removed: the screen is subscribed to
 * that exact entry, and removing it (queryClient.clear() does) leaves the screen holding the old
 * user forever — the app then stays on a loading page instead of showing the login page.
 * Everything else belongs to the person who just left and is dropped.
 */
export function forgetSession(queryClient: QueryClient) {
  queryClient.setQueryData(ME_KEY, null);
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
}
