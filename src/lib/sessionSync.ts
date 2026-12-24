// The signed-in user's id inside the stored "user" JSON, or null.
export const storedUserId = (raw: string | null): string | null => {
  try {
    return JSON.parse(raw ?? "null")?.data?.user?._id ?? null;
  } catch {
    return null;
  }
};

// Another tab signed out or signed in as someone else: this tab's data belongs to nobody now.
export const sessionOwnerChanged = (key: string | null, storedUserRaw: string | null, currentUserId: string | null): boolean =>
  (key === "user" || key === null) && storedUserId(storedUserRaw) !== currentUserId;
