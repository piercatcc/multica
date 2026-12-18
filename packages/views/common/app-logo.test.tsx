import { expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { AppLogo } from "./app-logo";

it("uses the supplied logo and falls back to the initial when loading fails", () => {
  const { container } = render(<AppLogo slug="example" logo="/icon.svg" />);
  const logo = container.querySelector("img")!;
  expect(logo.getAttribute("src")).toBe("/icon.svg");
  fireEvent.error(logo);
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toBe("E");
});

it("uses the bundled mark for Feishu without a network request", () => {
  const { container } = render(<AppLogo slug="feishu" />);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("svg")).not.toBeNull();
});
