import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/**
 * Generates the deterministic AcroForm fixture the form specs upload:
 * two text fields ("full_name", "company") with drawn labels.
 * The generated PDF is gitignored; field names and labels are fixed.
 */
export default async function globalSetup(): Promise<void> {
  const fixturePath = "tests/e2e/fixtures/g4-acroform.pdf";
  mkdirSync(dirname(fixturePath), { recursive: true });

  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();

  page.drawText("Full name", {
    x: 72,
    y: 700,
    size: 12,
    font,
    color: rgb(0, 0, 0),
  });
  const fullName = form.createTextField("full_name");
  fullName.addToPage(page, { x: 72, y: 664, width: 300, height: 24 });

  page.drawText("Company", {
    x: 72,
    y: 620,
    size: 12,
    font,
    color: rgb(0, 0, 0),
  });
  const company = form.createTextField("company");
  company.addToPage(page, { x: 72, y: 584, width: 300, height: 24 });

  const bytes = await doc.save();
  writeFileSync(fixturePath, bytes);
}
