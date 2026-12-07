import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  EXTENSION_MODELS,
  buildModelCatalog,
  resolveChatModelForRequest,
} from "@/lib/ai/model-catalog";

const OPENROUTER_ENV = {
  NODE_ENV: "test",
  OPENROUTER_API_KEY: "test-key",
} as NodeJS.ProcessEnv;

const XAVANI_ENV = {
  NODE_ENV: "test",
  XAVANI_API_KEY: "test-key",
  XAVANI_BASE_URL: "https://xavani.example/",
} as NodeJS.ProcessEnv;

describe("resolveChatModelForRequest", () => {
  it("collapses_unavailable_extension_slugs_to_primary_on_openrouter", () => {
    // Extension entries are catalogued but available:false (the UI hides
    // them / shows "soon"), so they must collapse to the primary "omera"
    // selection — never pass through to a not-launched premium slug.
    // NOTE: no AVAILABLE non-primary extension slug exists today (every
    // EXTENSION_MODELS entry is available:false and buildModelCatalog
    // forces false), so there is no positive extension passthrough case to
    // pin; the only available entry is the primary itself, whose
    // passthrough is covered by the default-selection assertions below.
    // Do not flip a slug to available:true just for a test (product call).
    for (const ext of EXTENSION_MODELS) {
      expect(resolveChatModelForRequest(ext.id, OPENROUTER_ENV)).toEqual({
        provider: "openrouter",
        modelId: "omera",
      });
    }
    expect(resolveChatModelForRequest("openai/gpt-4o", OPENROUTER_ENV)).toEqual({
      provider: "openrouter",
      modelId: "omera",
    });
  });

  it("collapses_the_attempt3_fallback_slug_to_primary_because_it_is_not_in_the_catalog", () => {
    // The chat page's third retry attempt sends
    // google/gemini-2.5-flash-lite. That slug is NOT in the model catalog
    // (catalog = "omera" primary + extension previews), so it legitimately
    // collapses to the primary/"omera" selection on both providers.
    expect(
      resolveChatModelForRequest(
        "google/gemini-2.5-flash-lite",
        OPENROUTER_ENV,
      ),
    ).toEqual({ provider: "openrouter", modelId: "omera" });
    expect(
      resolveChatModelForRequest(
        "google/gemini-2.5-flash-lite",
        XAVANI_ENV,
      ),
    ).toEqual({ provider: "xavani", modelId: "omera" });
  });

  it("falls_back_to_primary_for_unknown_slugs_and_default_selection", () => {
    expect(
      resolveChatModelForRequest("evil/not-a-model", OPENROUTER_ENV),
    ).toEqual({ provider: "openrouter", modelId: "omera" });
    expect(resolveChatModelForRequest("omera", OPENROUTER_ENV)).toEqual({
      provider: "openrouter",
      modelId: "omera",
    });
    expect(resolveChatModelForRequest(undefined, OPENROUTER_ENV)).toEqual({
      provider: "openrouter",
      modelId: "omera",
    });
    expect(resolveChatModelForRequest(null, XAVANI_ENV)).toEqual({
      provider: "xavani",
      modelId: "omera",
    });
  });

  it("xavani_catalog_description_does_not_include_the_live_model_name", () => {
    const catalog = buildModelCatalog({
      ...XAVANI_ENV,
      XAVANI_MODEL: "some/live-model-slug",
    });
    const primary = catalog.models.find((m) => m.kind === "primary");
    expect(primary?.description).not.toContain("some/live-model-slug");
    expect(primary?.description).not.toContain("live-model");
  });

  it("keeps_xavani_on_the_primary_model_for_catalog_extension_slugs", () => {
    // Xavani serves only the Omera primary model, so an extension slug
    // resolves to "omera" there regardless of availability.
    expect(resolveChatModelForRequest("openai/gpt-4o", XAVANI_ENV)).toEqual({
      provider: "xavani",
      modelId: "omera",
    });
  });
});
