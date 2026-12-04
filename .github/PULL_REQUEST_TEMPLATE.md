## Summary
Briefly explain what changed and why.

## Related Issue
Closes #(issue)

## Verification Checklist
- [ ] `npm run lint` (`tsc --noEmit`) passes with zero errors
- [ ] `npm run build` succeeds cleanly
- [ ] Existing views and `data-testid` hooks remain intact (zero feature regression)
- [ ] Verified in `light`, `sepia`, and `dark` themes (no hardcoded hex leaks)
