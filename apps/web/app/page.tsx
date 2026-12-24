"use client";

import { AppProviders } from "@/components/AppProviders";
import { AppShell } from "@/components/AppShell";

export default function Page() {
  return (
    <AppProviders>
      <AppShell />
    </AppProviders>
  );
}
