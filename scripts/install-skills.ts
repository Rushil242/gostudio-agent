// One-time setup: installs our own skill and the reviewed open-source skills into our fal account.
// Re-run it after editing skills/gostudio-director/SKILL.md.  Usage: npm run install-skills
import { readFileSync } from "node:fs";
import { createFalClient } from "@fal-ai/client";

const agent = createFalClient({ credentials: process.env.FAL_KEY }).agent;

// Open-source skills, pinned to the exact commit we reviewed (licenses are listed in the README).
const GITHUB_SKILLS = [
  { repoUrl: "https://github.com/fal-ai-community/skills", ref: "e3419a0ee8942cdd178dcb3aebee9b24e5f34a3f", subpath: "skills/ecommerce-product-photography" },
  { repoUrl: "https://github.com/smixs/visual-skills", ref: "1ec71a06ad3c650c70a65f7054b0ff4b59c760e3", subpath: "image" },
];

// Our skill: split the YAML frontmatter (name, description) from the Markdown body.
const file = readFileSync("skills/gostudio-director/SKILL.md", "utf8");
const [, front, body] = file.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)!;
const field = (k: string) => front.match(new RegExp(`^${k}: (.*)$`, "m"))![1];
const ours = { name: field("name"), description: field("description"), body: body.trim() };

const existing = (await agent.skills.list({ search: ours.name })).find((s) => s.name === ours.name && s.origin === "user");
if (existing) await agent.skills.save(existing.id, ours);
else await agent.skills.create(ours);
console.log(`✓ ${ours.name}`);

for (const source of GITHUB_SKILLS) {
  const preview = await agent.skills.previewImport(source);
  if (preview.warnings?.length) console.warn(`  warnings for ${source.repoUrl}:`, preview.warnings);
  const skill = await agent.skills.importFromGithub(source);
  console.log(`✓ ${skill.name}  (${source.repoUrl})`);
}
