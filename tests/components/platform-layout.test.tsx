// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user-1" }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/context/app-provider", () => ({
  useApp: vi.fn(),
}));
vi.mock("@/components/sidebar", () => ({
  Sidebar: () => null,
}));

import PlatformLayout from "@/app/(platform)/layout";
import { useApp } from "@/context/app-provider";
import {
  authAppValue,
  authFixtureFns,
  resetAuthFixture,
} from "../fixtures/authenticated-app";

function renderLayout() {
  vi.mocked(useApp).mockImplementation(() => authAppValue() as never);
  return render(
    <PlatformLayout>
      <div>page child</div>
    </PlatformLayout>,
  );
}

afterEach(() => {
  cleanup();
});

describe("platform layout sync error banner", () => {
  it("shows a dismissible banner when syncError is set", async () => {
    resetAuthFixture({ syncError: "DELETE_CONVERSATION_FAILED:500" });
    const first = renderLayout();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /couldn't delete that chat/i,
    );
    fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(authFixtureFns.clearSyncError).toHaveBeenCalledTimes(1);
    first.unmount();

    resetAuthFixture({ syncError: null });
    renderLayout();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("maps a refresh failure to a load message", async () => {
    resetAuthFixture({ syncError: "REFRESH_CONVERSATIONS_FAILED:fetch" });
    renderLayout();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /couldn't load your chats/i,
    );
  });

  it("renders no banner when there is no sync error", () => {
    resetAuthFixture({ syncError: null });
    renderLayout();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("page child")).toBeVisible();
  });
});
