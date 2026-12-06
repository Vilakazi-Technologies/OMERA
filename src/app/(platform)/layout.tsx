"use client";

import { useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Sidebar } from "@/components/sidebar";
import { useApp } from "@/context/app-provider";

function syncErrorMessage(syncError: string): string {
  if (syncError.startsWith("CREATE_CONVERSATION_FAILED")) {
    return "Couldn't start that chat. Please try again.";
  }
  if (syncError.startsWith("DELETE_CONVERSATION_FAILED")) {
    return "Couldn't delete that chat. Please try again.";
  }
  if (syncError.startsWith("REFRESH_CONVERSATIONS_FAILED")) {
    return "Couldn't load your chats. Please refresh the page.";
  }
  return "Couldn't sync your chats. Please try again.";
}

export default function PlatformLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const { isLoaded, isSignedIn } = useAuth();
  const { refreshSession, syncError, clearSyncError } = useApp();

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      router.replace("/login");
      return;
    }
    void refreshSession();
  }, [isLoaded, isSignedIn, router, refreshSession]);

  if (!isLoaded || !isSignedIn) {
    return (
      <div className="flex h-dvh items-center justify-center bg-[#050505] text-sm text-white/45">
        Loading Omera…
      </div>
    );
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-[#050505] text-white">
      <Sidebar />
      <main className="relative z-10 flex min-w-0 flex-1 flex-col pt-12 md:pt-0">
        {syncError !== null && (
          <div role="alert" className="shrink-0 px-4 pt-4">
            <div className="liquid-card mx-auto flex max-w-3xl items-center gap-3 rounded-2xl p-3 text-sm">
              <p className="min-w-0 flex-1 text-white/80">
                {syncErrorMessage(syncError)}
              </p>
              <button
                type="button"
                onClick={clearSyncError}
                className="shrink-0 rounded-xl px-3 py-1.5 text-xs text-white/60 transition hover:text-white"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
