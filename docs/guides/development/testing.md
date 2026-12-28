# 🧪 Testing Guide

Comprehensive guide for testing the Allo-Scrapper application.

**Last updated:** March 4, 2026

**Related Documentation:**
- [Installation Guide](../../getting-started/installation.md) - Development environment setup
- [Contributing Guide](../../../CONTRIBUTING.md) - Testing requirements for contributions
- [Troubleshooting Guide](../../troubleshooting/common-issues.md) - Test failures

---

## Table of Contents

- [Overview](#overview)
- [Testing Multiple Packages](#testing-multiple-packages)
- [Unit Tests](#unit-tests)
- [Integration Tests (E2E)](#integration-tests-e2e)
- [Test Coverage](#test-coverage)
- [Writing Tests](#writing-tests)
- [Testing a PR's Docker Image](#testing-a-prs-docker-image)

---

## Overview

The project uses a comprehensive testing strategy:
- **Unit Tests** (Vitest) - Fast, isolated tests for functions and modules
- **Integration Tests** (Playwright) - End-to-end tests for full-stack workflows
- **Coverage Tracking** - Code coverage targets enforced

**Test-Driven Development (TDD) is mandatory** for all contributions. See [Contributing Guide](../../../CONTRIBUTING.md) for the required TDD workflow.

---

## Testing Multiple Packages

This project has test suites in three packages with different testing frameworks and purposes:

### Server Tests (Vitest)
```bash
cd server
npm test                # Watch mode
npm run test:run        # Single run
npm run test:coverage   # With coverage
```

### Scraper Microservice Tests (Vitest)
```bash
cd scraper
npm test                # Watch mode
npm run test:run        # Single run
```

### Client Tests (Vitest + React Testing Library)
```bash
cd client
npm test                # Run client tests
```

### Run All Tests
```bash
# Check current test counts across all packages
cd server && npm run test:run
cd ../scraper && npm run test:run
cd ../client && npm test
```

**Current Test Status:**
- **Server**: ~569 passing tests + 13 skipped = 582 tests across 35 test files
- **Scraper**: ~32 passing tests across 5 test files
- **Client**: ~168 passing tests across 17 test files
- **E2E**: 14 Playwright spec files
- **Total**: ~769 tests across 69+ test files (all packages combined)

> **Note**: Test counts change frequently as the codebase evolves. Use the commands above to check current counts.

---

## Unit Tests

### Technology

- **Framework**: [Vitest](https://vitest.dev/) - Fast, modern test runner
- **Assertion Library**: Built-in Vitest assertions
- **Mocking**: Vitest mocks and spies
- **Location**: `server/src/**/*.test.ts` (co-located) + `server/tests/` (dedicated test directory)

### Running Unit Tests

```bash
cd server

# Watch mode (recommended for development)
npm test

# Single run
npm run test:run

# With coverage report
npm run test:coverage

# Interactive UI
npm run test:ui
```

### Test Files

The server package contains comprehensive test coverage across multiple areas:

**Key Test Categories:**
- **API Routes**: Authentication, theaters, movies, users, settings, reports
- **Database**: Queries, migrations, benchmarks, user management, settings
- **Scraping**: HTML parsing, JSON parsing, HTTP client, utilities
- **Services**: Theme generation, system info, Redis client
- **Middleware**: Admin authorization, rate limiting
- **Utilities**: Date functions, image validation, HTML decoding, CORS config

**Current Test Count:**
```bash
# Check current server test count
cd server && npm run test:run
# Shows: ~569 passing + 13 skipped = 582 tests across 35 test files
```

**Major Test Files Include:**
- `theater-json-parser.test.ts` - JSON-based showtime parsing (51 tests)
- `users.test.ts` - User management API (54 tests)
- `theater-parser.test.ts` - HTML parsing for theaters (30 tests)
- `user-queries.test.ts` - Database user operations (30 tests)
- `queries.test.ts` - Core database queries (28 tests)
- `date.test.ts` - Date utility functions (24 tests)
- `html-decode.test.ts` - HTML entity decoding (23 tests)
- `migrations.test.ts` - Database schema migrations (22 tests)
- And many more...

### Test Fixtures

- **Location**: `server/tests/fixtures/`
- **Content**: 4 fixture files totaling ~1.6MB
  - `theater-c0072-page.html` - Theater Épée de Bois
  - `theater-c0089-page.html` - Theater Example
  - `theater-w7504-page.html` - Club de l'Étoile
  - `movie-page.html` - Movie detail page
- **Purpose**: Realistic testing with actual theater data from Allociné

**Adding fixtures:**
```bash
# Fetch HTML for a theater (replace CXXXX with actual theater ID)
curl "https://www.allocine.fr/seance/salle_gen_csalle=CXXXX.html" \
  -o server/tests/fixtures/theater-cxxxx-page.html

# Example: Fetch Club de l'Étoile theater page
curl "https://www.allocine.fr/seance/salle_gen_csalle=W7504.html" \
  -o server/tests/fixtures/theater-w7504-page.html
```

### Example Unit Test

```typescript
import { describe, it, expect } from 'vitest';
import { calculateWeekStart } from '../utils/date';

describe('calculateWeekStart', () => {
  it('should return last Wednesday for any day of week', () => {
    const result = calculateWeekStart(new Date('2024-02-15'));
    expect(result).toBe('2024-02-14'); // Last Wednesday
  });

  it('should return same date if input is Wednesday', () => {
    const result = calculateWeekStart(new Date('2024-02-14'));
    expect(result).toBe('2024-02-14');
  });
});
```

---

## Integration Tests (E2E)

### Technology

- **Framework**: [Playwright](https://playwright.dev/) - Modern E2E testing
- **Browsers**: Chromium, Firefox, WebKit (configurable)
- **Location**: `e2e/**/*.spec.ts`
- **Config**: `playwright.config.ts`

### When to Run E2E Tests

Run Playwright E2E tests when you modify:
- React components that interact with the backend API
- User workflows (button clicks, form submissions, navigation)
- Real-time features (SSE, WebSockets, live updates)
- Critical user paths (scraping, viewing schedules, reports)

### Running E2E Tests

See [CONTRIBUTING.md → E2E tests](../../../CONTRIBUTING.md#e2e-tests): prerequisites, commands, running one spec, report. CI does not run these tests.

`./scripts/integration-test.sh` does it all in one command: it starts the stack, runs the suite and removes the stack. It reads `E2E_PORT` too, for when port 3000 is already in use.

### E2E Test Guidelines

1. **Use the seeded data** - The stack's scraper cannot reach the source site, so a scrape always fails there. Extend `server/scripts/e2e-seed.ts` when a spec needs more data
2. **Run tests sequentially** - Config already set to `workers: 1` to avoid scrape conflicts
3. **Use data-testid selectors** - More stable than text-based selectors
4. **Handle timing** - Scrapes may complete quickly; use appropriate timeouts
5. **Clean state** - `npm run e2e:stack:up` starts again from the seeded data

### Known Limitations

- Some specs are out of date with the current UI and fail ([#1386](https://github.com/PhBassin/allo-scrapper/issues/1386))
- If tests interfere with each other, run `npm run e2e:stack:up` again

### Test Locations

```
e2e/                              # Playwright E2E tests (14 specs)
├── add-theater.spec.ts           # Adding a theater
├── admin-system.spec.ts          # Admin system information dashboard
├── auth-flow.spec.ts             # Authentication workflows
├── change-password.spec.ts       # Password change functionality
├── theater-scrape.spec.ts         # Theater scraping operations
├── database-schema.spec.ts       # Database schema validation
├── day-filter.spec.ts            # Day filtering functionality
├── movie-search.spec.ts           # Movie search features
├── reports-navigation.spec.ts    # Reports page navigation
├── scrape-progress.spec.ts       # Scrape progress monitoring
├── seeded-data.spec.ts           # What the E2E stack promises to the other specs
├── showtime-buttons.spec.ts      # Showtime button interactions
├── theme-application.spec.ts     # Theme customization
└── user-management.spec.ts       # User CRUD operations

playwright.config.ts              # Playwright configuration
docker-compose.e2e.yml            # E2E stack, on top of docker-compose.yaml
scripts/e2e-stack.sh              # Starts, seeds and removes the E2E stack
server/scripts/e2e-seed.ts        # Seeded data
scripts/integration-test.sh       # Stack + suite + cleanup in one command
```

### Example E2E Test

```typescript
import { test, expect } from '@playwright/test';

test('should display theaters list', async ({ page }) => {
  await page.goto('/');
  
  // Wait for theaters to load
  await expect(page.getByTestId('theater-list')).toBeVisible();
  
  // Verify at least one theater is displayed
  const theaters = page.getByTestId('theater-card');
  await expect(theaters).toHaveCount({ min: 1 });
});
```

---

## Test Coverage

### Coverage Targets

The project enforces minimum code coverage thresholds:

| Metric | Target | Description |
|--------|--------|-------------|
| **Lines** | ≥ 80% | Percentage of code lines executed |
| **Functions** | ≥ 80% | Percentage of functions called |
| **Statements** | ≥ 80% | Percentage of statements executed |
| **Branches** | ≥ 65% | Percentage of conditional branches taken |

### Viewing Coverage

```bash
cd server

# Generate coverage report
npm run test:coverage

# Reports are generated in:
# - Terminal (summary)
# - coverage/index.html (detailed HTML report)

# Open HTML report
open coverage/index.html
```

### Coverage Configuration

Located in `server/vitest.config.ts`:

```typescript
export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      lines: 80,
      functions: 80,
      branches: 65,
      statements: 80,
      // Apply thresholds per file, not globally
      perFile: true,
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/types/**',
        // Extensive exclusion list - see vitest.config.ts for full list
        'src/app.ts',
        'src/index.ts',
        'src/db/**',
        'src/routes/**',
        'src/middleware/**',
        'src/utils/**',
        // ... and more
      ],
    },
  },
});
```

> **Note**: Coverage thresholds are enforced per file (`perFile: true`), but many files are excluded from coverage requirements (routes, db, middleware, utils). See `server/vitest.config.ts` for the complete exclusion list.

### Coverage Reporting

- **CI/CD**: Coverage is enforced in GitHub Actions workflows
- **Pull Requests**: Coverage must not decrease
- **Failing Coverage**: Blocks pre-push hook and CI builds

---

## Writing Tests

### TDD Workflow (Mandatory)

**CRITICAL: Write tests BEFORE implementation.**

#### TDD Cycle

```
1. RED    → Write a failing test for the expected behavior
2. GREEN  → Write minimal code to make the test pass
3. REFACTOR → Improve code while keeping tests green
4. REPEAT
```

#### Example TDD Session

```bash
# 1. Write failing test
# server/src/services/scraper/theater-parser.test.ts

describe('parseTheaterPage', () => {
  it('should extract theater name from HTML', () => {
    const html = '<h1 class="theater-name">Épée de Bois</h1>';
    const result = parseTheaterPage(html);
    expect(result.name).toBe('Épée de Bois');
  });
});

# 2. Run test (should FAIL)
npm test

# 3. Implement minimal code to pass
# server/src/services/scraper/theater-parser.ts

export function parseTheaterPage(html: string) {
  const $ = cheerio.load(html);
  const name = $('.theater-name').text();
  return { name };
}

# 4. Run test (should PASS)
npm test

# 5. Refactor if needed
# 6. Repeat for next feature
```

### Test Organization

```
server/
├── src/                                   # Co-located tests
│   ├── services/
│   │   ├── scraper/
│   │   │   ├── theater-parser.ts          # Implementation
│   │   │   ├── theater-parser.test.ts     # Tests
│   │   │   └── ...
│   ├── routes/
│   │   ├── auth.ts                        # Implementation
│   │   ├── auth.test.ts                   # Tests
│   │   └── ...
│   └── utils/
│       ├── date.ts                        # Implementation
│       ├── date.test.ts                   # Tests
│       └── ...
└── tests/                                 # Dedicated test directory
    ├── services/
    │   └── redis-client.test.ts           # Integration tests
    └── fixtures/                          # Test HTML files
        ├── theater-c0072-page.html
        ├── theater-c0089-page.html
        ├── theater-w7504-page.html
        └── movie-page.html

scraper/
└── tests/unit/                            # Scraper microservice tests
    ├── logger.test.ts
    ├── metrics.test.ts
    ├── redis-client.test.ts
    ├── tracer.test.ts
    └── scraper/
        └── utils.test.ts

client/
└── src/                                   # React component tests
    ├── components/
    │   ├── ScrapeButton.test.tsx
    │   └── ...
    ├── pages/
    │   ├── HomePage.test.tsx
    │   └── ...
    └── utils/
        ├── date.test.ts
        └── ...
```

### Best Practices

#### Unit Tests

```typescript
// ✅ Good - Isolated, fast, focused
describe('calculateWeekStart', () => {
  it('should return last Wednesday for Friday', () => {
    const result = calculateWeekStart(new Date('2024-02-16'));
    expect(result).toBe('2024-02-14');
  });
});

// ❌ Bad - Testing multiple concerns
it('should do everything', () => {
  const result = complexFunction();
  expect(result.field1).toBe('value');
  expect(result.field2).toBe(42);
  expect(result.field3).toEqual([]);
  // Too many assertions = hard to debug
});
```

#### E2E Tests

```typescript
// ✅ Good - Uses data-testid selectors
await page.getByTestId('theater-list').click();

// ❌ Bad - Fragile text-based selectors
await page.getByText('Theaters').click(); // Breaks if text changes
```

#### Test Names

```typescript
// ✅ Good - Descriptive, behavior-focused
it('should return 404 when theater does not exist', () => {});

// ❌ Bad - Implementation-focused
it('should call database query', () => {});
```

### Mocking

```typescript
import { vi } from 'vitest';
import * as db from '../db/queries';

// Mock database queries
vi.spyOn(db, 'getTheaterById').mockResolvedValue({
  id: 'W7504',
  name: 'Épée de Bois',
});

// Test code that uses getTheaterById
```

### Testing Async Code

```typescript
it('should fetch theater data', async () => {
  const result = await fetchTheater('W7504');
  expect(result).toEqual({
    id: 'W7504',
    name: 'Épée de Bois',
  });
});
```

---

## Git Hooks

The project includes a pre-push hook that automatically runs:

```bash
# Install hooks (run once after cloning)
./scripts/install-hooks.sh
```

**Pre-push hook runs:**
1. TypeScript type checking (`tsc --noEmit`)
2. Unit tests (`npm run test:run`)

**If either fails, the push is blocked** until issues are resolved.

---

## Continuous Integration

Tests run automatically on every push via GitHub Actions:

```yaml
# .github/workflows/docker-build-push.yml
- name: Run tests
  run: |
    cd server
    npm ci
    npm run test:run
```

**CI Requirements:**
- All tests must pass
- Coverage targets must be met
- TypeScript must compile without errors

---

## Testing a PR's Docker Image

For pull requests opened from a branch of this repository (not from a fork), the **Docker Build & Push** workflow builds and publishes both images, tagged with the PR number:

- `ghcr.io/phbassin/allo-scrapper:pr-<number>` (API + client)
- `ghcr.io/phbassin/allo-scrapper-scraper:pr-<number>` (scraper)

The workflow's **Summary** page shows the exact `docker pull` command under "Test this PR".

To run the whole stack with the PR images, set `IMAGE_TAG`, which `docker-compose.yaml` uses for both images:

```bash
IMAGE_TAG=pr-141 docker compose up -d
curl http://localhost:3000/api/health
```

### Available Tags

| Tag | Created on | Purpose |
|-----|------------|---------|
| `pr-<number>` | Every commit of a PR | Testing before merge |
| `sha-<commit>` | Every build | A specific commit, for debugging |
| `develop` | Push to `develop` | Latest development build |
| `<version>`, `<major>.<minor>`, `<major>` | Version tag `v*` | A specific release |
| `latest`, `stable` | Version tag `v*` | Latest release |

### Cleaning Up

The weekly **GHCR cleanup** workflow deletes `pr-*` images older than 7 days and keeps those of the 5 most recent PRs, so you don't need to delete your PR images by hand.

### Building Images Locally

The client's application name is baked in at build time through the `VITE_APP_NAME` build argument (default `Allo-Scrapper`):

```bash
docker compose -f docker-compose.build.yml build --build-arg VITE_APP_NAME="My Custom Name"
```

---

## Troubleshooting Tests

### Common Issues

#### Tests fail with "Cannot find module"
```bash
# Install dependencies, from the repository root
npm install --legacy-peer-deps
```

#### Tests timeout
```bash
# Increase timeout in vitest.config.ts
export default defineConfig({
  test: {
    testTimeout: 10000, // 10 seconds
  },
});
```

#### E2E tests fail with "Connection refused"
```bash
# Start the E2E stack first, on another port if the app already uses 3000
export E2E_PORT=3300
npm run e2e:stack:up
npm run e2e
```

#### Coverage below threshold
```bash
# View coverage report to find untested code
npm run test:coverage
open coverage/index.html

# Write tests for uncovered code
```

See [Troubleshooting Guide](../../troubleshooting/common-issues.md) for more test-related issues.

---

## Related Documentation

- [Installation Guide](../../getting-started/installation.md) - Development environment
- [Contributing Guide](../../../CONTRIBUTING.md) - Testing requirements
- [CI/CD Guide](./cicd.md) - Continuous integration workflows
- [Troubleshooting Guide](../../troubleshooting/common-issues.md) - Test failures

---

[← Back to Documentation](../../README.md)
