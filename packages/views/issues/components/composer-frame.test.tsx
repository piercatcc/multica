import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithI18n } from "../../test/i18n";
import { ComposerToolbar } from "./composer-frame";

describe("ComposerToolbar", () => {
  it("keeps recipients beside the tools and send button", () => {
    renderWithI18n(
      <ComposerToolbar
        hasRecipients
        recipients={<span>Lambda · Will start when sent</span>}
        tools={<button type="button">Attach file</button>}
        send={<button type="button">Send</button>}
      />,
    );
    expect(screen.getByText("Lambda · Will start when sent")).toBeVisible();
    expect(screen.getByRole("button", { name: "Send" })).toBeVisible();
  });

  it("shows the tools and send without recipients", () => {
    renderWithI18n(
      <ComposerToolbar
        hasRecipients={false}
        recipients={null}
        tools={<button type="button">Attach file</button>}
        send={<button type="button">Send</button>}
      />,
    );
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Attach file", "Send"]);
  });
});
