import test from "node:test"
import assert from "node:assert/strict"
import { t } from "../src/shared/i18n/runtime"
import { truncate, str } from "../src/background/tools/types"

test("browser loader resolves extensionless imports", () => {
  assert.equal(t("common.cancel"), "Cancel")
  assert.equal(str("x"), "x")
  assert.equal(truncate("abcdef", 3), "abc\n\n[output truncated at 3 characters]")
})
