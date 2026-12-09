## Summary

<!-- Provide a brief description of your changes (1-3 sentences) -->

## Related Issue

<!-- Link to the issue this PR addresses. Use "Closes #123" to auto-close the issue when merged -->
Closes #

## Type of Change

<!-- Check all that apply -->

- [ ] `fix` - Bug fix (non-breaking change that fixes an issue)
- [ ] `feat` - New feature (non-breaking change that adds functionality)
- [ ] `feat!` - Breaking change (fix or feature that would cause existing functionality to change)
- [ ] `docs` - Documentation only changes
- [ ] `test` - Adding or updating tests
- [ ] `refactor` - Code change that neither fixes a bug nor adds a feature
- [ ] `perf` - Performance improvement
- [ ] `chore` - Maintenance (dependencies, configuration, etc.)
- [ ] `ci` - CI/CD changes

## Changes Made

<!-- List the main changes in this PR -->

- 
- 
- 

## Testing

<!-- Describe how you tested your changes -->

### Tests Added/Modified

- [ ] Unit tests added
- [ ] Unit tests updated
- [ ] Integration tests added
- [ ] No tests needed (explain why)

### Test Commands Run

```bash
# Paste the commands you ran and their output
npm run test:run
npm run test:coverage
```

## Documentation

<!-- Check if documentation was updated -->

- [ ] README.md updated (if applicable)
- [ ] DEPLOYMENT.md updated (if applicable)
- [ ] Code comments added for complex logic
- [ ] No documentation changes needed

## Checklist

<!-- Ensure all items are checked before requesting review -->

### Before Submitting

- [ ] I have read the [CONTRIBUTING.md](../CONTRIBUTING.md) guidelines
- [ ] My commits follow [Conventional Commits](https://www.conventionalcommits.org/) format
- [ ] Each commit is atomic (one logical change per commit)
- [ ] I have performed a self-review of my code
- [ ] I have added tests that prove my fix/feature works (TDD)
- [ ] All tests pass locally (`npm run test:run`)
- [ ] Code coverage is maintained or improved

### Release PRs only (`develop` → `main`)

- [ ] A version label is added (`patch`, `minor` or `major`)
- [ ] The description has a **Deployment changes** section listing the new or changed env vars and compose changes since the last release, or "None" (see [CONTRIBUTING.md → Releases and versioning](../CONTRIBUTING.md#releases-and-versioning))
- [ ] `newTag` in `deploy/k8s/kustomization.yaml` is set to the version this release will get, and the compose changes are mirrored in `deploy/k8s/`

### Code Quality

- [ ] My code follows the existing code style
- [ ] I have removed any debugging code or console.logs
- [ ] No new warnings are introduced
- [ ] TypeScript compiles without errors
- [ ] If a service of `docker-compose.yaml` changed (image, env var, command, volume): the same change is made in `deploy/k8s/`

## Screenshots (if applicable)

<!-- Add screenshots to help explain your changes, especially for UI changes -->

## Additional Notes

<!-- Any additional information that reviewers should know -->
