import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { createRouter, RouterProvider } from "@tanstack/react-router";

import { startPreferences } from "./features/preferences/preferences.ts";
import { startRepositoryLayout } from "./features/projects/projectLayoutStore.ts";
import { routeTree } from "./routeTree.gen.ts";
import { startHubConnection } from "./rpc/hubConnection.ts";
import { startSession } from "./rpc/session.ts";

import "./styles.css";

const router = createRouter({ routeTree, defaultPreload: "intent" });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const root = document.getElementById("root");

if (root === null) {
  throw new Error("The page is missing its #root element.");
}

startPreferences();
startRepositoryLayout();
startSession();
startHubConnection();
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
