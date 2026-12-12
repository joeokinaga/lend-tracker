import { describe, expect, it } from "vitest";
import { isTestAuthEnabled, UnsafeTestModeError } from "./test-mode";

describe("isTestAuthEnabled", () => {
  describe("AUTH_TEST_MODE is not set", () => {
    it("is off in every environment, including a missing ENVIRONMENT", () => {
      for (const ENVIRONMENT of [undefined, "development", "production", "staging", ""]) {
        expect(isTestAuthEnabled({ ENVIRONMENT })).toBe(false);
      }
      expect(isTestAuthEnabled({})).toBe(false);
    });
  });

  describe("in the development environment", () => {
    it("is on only for exactly '1'", () => {
      expect(isTestAuthEnabled({ ENVIRONMENT: "development", AUTH_TEST_MODE: "1" })).toBe(true);
    });

    it("is off for any other value", () => {
      for (const AUTH_TEST_MODE of ["0", "", "true", "yes", " 1", "1 ", "01", "on"]) {
        expect(isTestAuthEnabled({ ENVIRONMENT: "development", AUTH_TEST_MODE })).toBe(false);
      }
    });
  });

  describe("outside development, AUTH_TEST_MODE existing at all is an error", () => {
    // "0" and "" are included on purpose: the variable must not be there, whatever its value.
    const values = ["1", "0", "", "true"];
    const environments = [undefined, "production", "staging", "", "Development", "dev"];

    it("throws for every value in every non-development environment", () => {
      for (const ENVIRONMENT of environments) {
        for (const AUTH_TEST_MODE of values) {
          expect(
            () => isTestAuthEnabled({ ENVIRONMENT, AUTH_TEST_MODE }),
            `ENVIRONMENT=${String(ENVIRONMENT)} AUTH_TEST_MODE=${AUTH_TEST_MODE}`,
          ).toThrow(UnsafeTestModeError);
        }
      }
    });

    it("fails closed when ENVIRONMENT is missing (a production config that forgot it)", () => {
      expect(() => isTestAuthEnabled({ AUTH_TEST_MODE: "1" })).toThrow(UnsafeTestModeError);
    });

    it("does not put any variable value in the error message", () => {
      const error = (() => {
        try {
          isTestAuthEnabled({ ENVIRONMENT: "production-secret-name", AUTH_TEST_MODE: "secret-1" });
        } catch (e) {
          return e as Error;
        }
      })();
      expect(error?.message).not.toMatch(/production-secret-name|secret-1/);
    });
  });
});
