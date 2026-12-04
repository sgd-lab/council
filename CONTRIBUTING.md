# Contributing to `/council`

Thank you for helping improve `/council`. We prioritize **high-signal, well-tested changes** over commit volume.

## Workflow
1. Check existing **Issues** (or open a new one) before starting large architectural changes.
2. Branch off `main` using a descriptive name (`feat/...`, `fix/...`, `docs/...`).
3. Keep changes focused, preserve existing features and `data-testid` hooks, and use semantic CSS tokens (`bg-desk`, `bg-paper`, `text-ink`, `border-hairline`) instead of hardcoded hex colors.
4. Verify your build locally before opening a Pull Request:
   ```bash
   npm run lint
   npm run build
   ```
5. Open a clear **Pull Request** describing what changed, why, and how it was tested.

New to GitHub workflows? Read our plain-language **[Git & GitHub Collaboration Guide](docs/GIT_COLLABORATION_GUIDE.md)**.
