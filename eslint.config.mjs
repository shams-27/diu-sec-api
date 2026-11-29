import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["dist/**", "src/packages/contracts/dist/**", "node_modules/**", "uploads/**"],
  },
  {
    files: ["src/**/*.ts", "tests/**/*.ts"],
    extends: [tseslint.configs.recommended],
    languageOptions: { parserOptions: { ecmaVersion: "latest", sourceType: "module" } },
  },
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    rules: { "no-unused-vars": "error", "no-undef": "error" },
  },
);
