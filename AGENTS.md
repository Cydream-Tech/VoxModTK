# VoxModTK Agent Guide

This is the Voxel Playground mod authoring project.

Before changing mods, read `Skills/SKILL.md`, then read the specific files it references under `Skills/references/` for the task at hand.

## Unity CLI and Codex

Unity CLI control is enabled for this project through the official `com.unity.pipeline` package. Use `.agents/skills/unity-cli/SKILL.md` and `.agents/skills/unity-pipeline/SKILL.md` for this integration. The separate UnitySkills CLI binding gate applies only to its REST cold-start integration.

Codex's `unity` MCP server is pinned to this project. `.codex/config.toml` records the installed executable and project path; use that absolute executable if an existing shell has not picked up the updated PATH.

Always target this project explicitly with `--project-path` when issuing Unity CLI commands. Check `unity command editor_status` and discover command schemas with `unity command --query <name>` before acting. Enable `set_autotick` for background editor work, and use the live editor to edit scenes, prefabs, and assets.

## Pie Unity RPC

For pie-unity RPC, use the `pie-unity-rpc` skill from this Unity project's resolved `com.pie.agent` package. Do not use a copied global skill and do not add a project-local launcher.

Find the package-contained RPC skill from the project root in this order:

1. `Packages/com.pie.agent/Skills/pie-unity-rpc/SKILL.md`
2. `Library/PackageCache/com.pie.agent@*/Skills/pie-unity-rpc/SKILL.md`
3. `Library/PackageCache/com.pie.agent*/Skills/pie-unity-rpc/SKILL.md`

If the package copy is missing, ask the user to open the Unity project once so Unity resolves packages. After finding `SKILL.md`, run the adjacent `pie-unity-rpc.js`.

Treat every pie-unity host as a tool host. VoxModTK Editor and Voxel Playground runtime hosts both expose capabilities through `/manifest`; choose the host by the capability needed for the user's task, not by assuming behavior from editor/runtime mode.
