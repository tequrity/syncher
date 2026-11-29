// The rules of the Obsidian community directory review. Run with: bash scripts/lint.sh
import { defineConfig } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';

export default defineConfig([
	...obsidianmd.configs.recommended,
	{ languageOptions: { parserOptions: { projectService: { allowDefaultProject: ['eslint.config.*'] } } } },
]);
