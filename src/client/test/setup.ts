import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Testing Library only unmounts by itself when test functions are globals; this project imports
// them explicitly, so unmount after each test here.
afterEach(() => {
  cleanup();
});
