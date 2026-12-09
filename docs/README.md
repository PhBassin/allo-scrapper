# Allo-Scrapper Documentation

Welcome to the Allo-Scrapper documentation. This guide will help you get started, deploy, develop, and maintain your theater showtimes aggregator.

## 📚 Documentation Structure

Our documentation is organized following the [Divio Documentation System](https://documentation.divio.com/):

### 🚀 [Getting Started](./getting-started/)
New to Allo-Scrapper? Start here for quick setup and configuration guides.

- [Quick Start](./getting-started/quick-start.md) - Get up and running in 5 minutes
- [Installation](./getting-started/installation.md) - Detailed installation instructions
- [Configuration](./getting-started/configuration.md) - Environment variables and settings

### 📖 [Guides](./guides/)
Step-by-step tutorials and how-to guides for common tasks.

**Browse all guides** → [Guides Hub](./guides/)

#### Deployment
- [Production Deployment](./guides/deployment/production.md) - Deploy to production
- [Docker Setup](./guides/deployment/docker.md) - Docker configuration and profiles
- [Kubernetes](../deploy/k8s/README.md) - Kustomize template (`kubectl apply -k deploy/k8s`)
- [Backup & Restore](./guides/deployment/backup-restore.md) - Database backup workflows
- [Monitoring](./guides/deployment/monitoring.md) - Observability stack setup
- [Networking](./guides/deployment/networking.md) - Network configuration and SSL

#### Development
- [Development Setup](./guides/development/setup.md) - Local development environment
- [Testing](./guides/development/testing.md) - Unit, integration, and E2E tests
- [Contributing](../CONTRIBUTING.md) - Contributing guidelines
- [CI/CD](./guides/development/cicd.md) - Continuous integration and deployment

#### Administration
- [Admin Panel](./guides/administration/admin-panel.md) - Admin panel user guide
- [White-Label Configuration](./guides/administration/white-label.md) - Customize branding
- [User Management](./guides/administration/user-management.md) - Manage users and roles

### 📋 [Reference](./reference/)
Technical reference documentation for APIs, database schema, and architecture.

- [**API Reference**](./reference/api/) - Complete REST API documentation
- [**Database**](./reference/database/) - Schema and migrations
- [**Scripts**](./reference/scripts/) - Automation scripts reference
- [**Architecture**](./reference/architecture/) - System design and diagrams

### 🔧 [Troubleshooting](./troubleshooting/)
Solutions to common issues and debugging guides.

- [Common Issues](./troubleshooting/common-issues.md) - Frequently encountered problems
- [Database Issues](./troubleshooting/database.md) - PostgreSQL troubleshooting
- [Docker Issues](./troubleshooting/docker.md) - Container and networking problems
- [Networking Issues](./troubleshooting/networking.md) - Connection and SSL issues
- [Scraper Issues](./troubleshooting/scraper.md) - Scraping failures and debugging

### 📦 [Project](./project/)
Project meta-documentation, changelog, and planning documents.

- [Changelog](./project/changelog.md) - Version history and release notes
- [Security](../SECURITY.md) - Security policy and how to report a vulnerability
- [Contributing](../CONTRIBUTING.md) - Workflow, checks, merge and releases
- [White-Label Roadmap](./project/white-label-plan.md) - Feature implementation plan

---

## Quick Links

- **First time here?** → [Getting Started](./getting-started/)
- **Deploying to production?** → [Production Deployment](./guides/deployment/production.md)
- **Looking for API docs?** → [API Reference](./reference/api/)
- **Something not working?** → [Troubleshooting](./troubleshooting/)
- **Want to contribute?** → [Contributing Guide](../CONTRIBUTING.md)

---

## Need Help?

- **Issues & Bug Reports**: [GitHub Issues](https://github.com/yourusername/allo-scrapper/issues)
- **Discussions**: [GitHub Discussions](https://github.com/yourusername/allo-scrapper/discussions)
- **Security Issues**: See [Security Policy](../SECURITY.md)

---

[← Back to Main README](../README.md)
