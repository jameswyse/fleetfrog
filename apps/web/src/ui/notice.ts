import type { ToastRequest } from "effect/ui/kit";

export const notice = (id: string) => ({
  cleared: { _tag: "RequestedClose", id } satisfies ToastRequest,
  confirmed: (title: string): ToastRequest => ({
    _tag: "RequestedAdd",
    toast: { id, title, type: "confirmed" },
  }),
  failed: (title: string): ToastRequest => ({
    _tag: "RequestedAdd",
    toast: { id, title, type: "error", timeout: 0 },
  }),
});
