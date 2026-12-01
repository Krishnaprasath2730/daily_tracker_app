// Sign-out must reach the screen: the app shell watches the "who is signed in" cache entry,
// so that entry has to be updated in place. Removing it left the app on a loading page after logout.
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { forgetSession, ME_KEY } from "../client/src/lib/session-cache";

const user = { id: 1, employeeCode: "ADMIN", role: "admin" };
const clients: QueryClient[] = [];

/** A cache with a signed-in user, some page data, and a "screen" subscribed to the user entry. */
function signedInApp() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  clients.push(queryClient);
  queryClient.setQueryData(ME_KEY, user);
  queryClient.setQueryData(["dashboard"], { reportsToday: 4 });
  queryClient.setQueryData(["reports", "summary"], { toVerify: 2, returned: 0 });
  const screen = new QueryObserver<typeof user | null>(queryClient, { queryKey: ME_KEY });
  const seen: (typeof user | null | undefined)[] = [];
  const unsubscribe = screen.subscribe((result) => seen.push(result.data));
  return { queryClient, screen, seen, unsubscribe };
}

afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
});

describe("sign-out clean-up of the data cache", () => {
  it("tells the screen that nobody is signed in", () => {
    const { queryClient, screen, seen, unsubscribe } = signedInApp();
    expect(screen.getCurrentResult().data).toEqual(user);

    forgetSession(queryClient);

    expect(screen.getCurrentResult().data).toBeNull();
    expect(seen.at(-1)).toBeNull();
    unsubscribe();
  });

  it("drops the previous person's data but keeps the sign-in entry", () => {
    const { queryClient, unsubscribe } = signedInApp();

    forgetSession(queryClient);

    expect(queryClient.getQueryData(["dashboard"])).toBeUndefined();
    expect(queryClient.getQueryData(["reports", "summary"])).toBeUndefined();
    expect(queryClient.getQueryCache().find({ queryKey: ME_KEY })).toBeDefined();
    expect(queryClient.getQueryData(ME_KEY)).toBeNull();
    unsubscribe();
  });

  it("documents the old bug: clearing the whole cache leaves the screen signed in", () => {
    const { queryClient, screen, seen, unsubscribe } = signedInApp();

    // What logout used to do.
    queryClient.clear();
    queryClient.setQueryData(ME_KEY, null);

    expect(screen.getCurrentResult().data).toEqual(user); // the screen never hears about it
    expect(seen).not.toContain(null);
    unsubscribe();
  });
});
