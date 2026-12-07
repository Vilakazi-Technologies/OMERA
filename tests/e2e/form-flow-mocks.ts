import type { Page, Route } from "@playwright/test";

/**
 * Deterministic API mocks for the form-page e2e specs. Shapes mirror the
 * current route responses consumed by src/app/(platform)/form/page.tsx:
 * analyze -> { sessionId, fileName, fields, revision, status, brief }
 * session GET/PATCH -> { session: {...}, revision } on PATCH.
 */
export type MockFormOptions = {
  patchShouldFail?: boolean;
  exportShouldFail?: boolean;
};

const SESSION_ID = "e2e-session";

type MockField = {
  id: string;
  label: string;
  prompt: string;
  required: boolean;
  kind: "text";
  value?: string;
};

function freshFields(): MockField[] {
  return [
    {
      id: "full_name",
      label: "Full name",
      prompt: "What is your full name?",
      required: true,
      kind: "text",
    },
    {
      id: "company",
      label: "Company",
      prompt: "What company is this for?",
      required: true,
      kind: "text",
    },
  ];
}

function json(route: Route, body: unknown, status = 200): Promise<void> {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

export async function mockFormFlow(
  page: Page,
  options: MockFormOptions = {},
): Promise<void> {
  const fields = freshFields();
  let revision = 1;
  let currentIndex = 0;

  const sessionPayload = () => ({
    id: SESSION_ID,
    fileName: "g4-acroform.pdf",
    fields,
    currentIndex,
    languageId: "eng",
    revision,
    status: "in_progress",
    brief: null,
  });

  await page.route("**/api/auth/session", async (route) => {
    await json(route, { userId: "user_e2e", persistence: "local" });
  });

  await page.route("**/api/forms/analyze", async (route) => {
    await json(route, {
      sessionId: SESSION_ID,
      fileName: "g4-acroform.pdf",
      fields,
      revision,
      status: "in_progress",
      brief: null,
    });
  });

  await page.route("**/api/forms/sessions/**", async (route) => {
    const request = route.request();
    const url = request.url();

    if (url.includes("/export")) {
      if (options.exportShouldFail) {
        await json(route, { error: "EXPORT_FAILED" }, 502);
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/pdf",
        headers: {
          "Content-Disposition":
            'attachment; filename="g4-acroform-completed.pdf"',
          "X-Form-Export-Mode": "acroform",
        },
        body: "%PDF-1.7 mock completed document",
      });
      return;
    }

    if (request.method() === "PATCH") {
      if (options.patchShouldFail) {
        await json(route, { error: "REVISION_CONFLICT" }, 409);
        return;
      }
      const body = (request.postDataJSON() ?? {}) as {
        answers?: Record<string, string | boolean>;
        currentIndex?: number;
        revision?: number;
      };
      if (body.revision !== revision) {
        await json(route, { error: "REVISION_CONFLICT" }, 409);
        return;
      }
      for (const [id, value] of Object.entries(body.answers ?? {})) {
        const field = fields.find((f) => f.id === id);
        if (field) field.value = String(value);
      }
      if (typeof body.currentIndex === "number") {
        currentIndex = body.currentIndex;
      }
      revision += 1;
      await json(route, { session: sessionPayload(), revision });
      return;
    }

    await json(route, { session: sessionPayload() });
  });
}
