# Excel-to-SQL Bridge

Single / Copy Dim.: [migration 106 and behavior](docs/packaging-copy-dimensions.md).

Packaging PIC permissions: [migration 105 and deployment notes](docs/packaging-pic-access.md).

Current user documentation: [User Guide](docs/user-guide.md)

Process flowcharts (open in a browser): [all current processes](docs/process-flowcharts.html)

Opportunity: [stage buttons (Proposed, Awarded, Lost, Close)](docs/opportunity-stages.md), [On hold and Abandoned (migration 186)](docs/opportunity-on-hold-abandoned.md) and [cost calculators (migration 180)](docs/cost-calculators.md).

Reports: [Overview of every Opportunity and the workflow steps of its items](docs/overview-report.md), and one [work status](docs/work-status.md) (Not started, In work, Ready to propose, Proposed… plus Late) on the Opportunity list, item grid and Overview.

Recipe confirmation [can be changed while a Packaging Request is open (migration 185)](docs/recipe-after-packaging-request.md).

Email notifications through Power Automate: [events, setup and retries (migration 184)](docs/email-notifications.md) and [endpoints kept by Admin (migration 182)](docs/webhook-endpoints.md). Attachments can be [copied to SharePoint (migration 183)](docs/attachments-sharepoint.md).

Test suite status: [November 2026 refresh, fixes and known failing specs](docs/test-suite-refresh-2026-11.md).

Architecture and performance: [November 2026 measured improvements, CI, formatting and screen addresses](docs/architecture-performance-2026-11.md).

Latest VM upgrade: [migrations 186-187 (On hold / Abandoned, Allergen comments, Overview, work status)](docs/vm-upgrade-186-to-187.md), for databases through 185. Before it: [184-185 (email notifications, Recipe confirmation)](docs/vm-upgrade-184-to-185.md), [179-183 (cost calculators, moisture text, Power Automate)](docs/vm-upgrade-179-to-183.md), [175-178 (sample details, Ingredients Master rules)](docs/vm-upgrade-175-to-178.md) and [172-174 (vendors, Sample Tracking, Recipe Code approval)](docs/vm-upgrade-172-to-174.md).

Earlier VM upgrade: [migrations 167-171 (Ingredient profile, Recipe Codes, NPD masters)](docs/vm-upgrade-167-to-171.md), for databases through 166.

Previous VM upgrade: [migration 164 (Process Type Default Recipes, per-line recipe Loss)](docs/vm-upgrade-164.md), for databases through 163.

Older VM upgrade: [migrations 160-163 (Duty breakdown, Payment term text, Mix version update, Mix item deletion)](docs/vm-upgrade-160-to-163.md), for databases through 159; apply [158-159](docs/vm-upgrade-158-to-159.md) first if needed.

Older VM upgrade: [combined migrations 142-147 and VM move checklist](docs/vm-upgrade-142-to-147.md), for databases already through 141 (also rerunnable if some of 142-147 are applied). If the VM is through 137, first apply [138-141](docs/vm-upgrade-138-to-141.md). If it is only through 116, first apply [117-137](docs/vm-upgrade-117-to-137.md), then 138-141. Deploy matching API/frontend files from the same commit. This release includes four packaging layers, pallet payload limits, reference copying, mandatory container proposals, and the complete-load 3D view. AI remains temporarily disabled.

For databases already through migration 104: [combined migrations 105-116 and deployment notes](docs/vm-upgrade-105-to-116.md).

For databases through migration 96: [combined migrations 97-104 and deployment notes](docs/vm-upgrade-097-to-104.md). For older databases, apply the prerequisite [89-96 bundle](docs/vm-upgrade-089-to-096.md) first, following its documented upgrade order.

Company migration documentation starts at: [Company Deployment and Handover Package](deployment/company/README.md)

Technical design references:

- [Authentication and deployment](docs/authentication-and-deployment.md)
- [Security hardening](docs/security-hardening.md)
- [ofi theme, dark mode, tables and navigation](docs/ofi-theme.md)
- [Transaction model](docs/transaction-model.md)
- [Packaging model](docs/packaging-model.md)
- [Packaging Configs: accepted packaging per Single/Mix product, reuse and Use Packaging Config (165-166)](docs/packaging-configs.md)
- [Packaging Final components and migration 99](docs/packaging-final-component.md)
- [Shared conversion output UoM and migration 100](docs/packaging-conversion-output-uom.md)
- [Response weight, Container Load and density defaults: migration 101](docs/response-weight-loading-density.md)
- [Opportunity change log](docs/opportunity-change-log.md)

Project layout and shared functions:

- Active workbooks: Admin_Master.xlsm, Product_Template.xlsm, Sales_Template.xlsm and Packaging_Template.xlsm.
- VBA sources: root .bas files. modHttpJson shares HTTP, date and encoding functions; modSaveConfirmation shares command counting and Save/Refresh dialogs.
- modPagination shares editable page-size validation, navigation and successful-load state. Run scripts/update_pagination_workbooks.ps1 with Excel closed to update all four workbook controls and entity paging procedures.
- Entity modules keep field mappings, authorization-related validation and transaction rules specific to their entities. Opportunity confirmations count serialized headers/items.
- Workbook maintenance scripts use scripts/workbook_backup.ps1 to create unique recovery copies under backups/. Existing before_* copies are also archived there; restore by copying the chosen workbook back while Excel is closed.
- SQL migrations, deployment scripts, tests, prototypes and Database_Structure.xlsx remain project assets. Keep migrations for repeatable deployment.
- backups/, Python bytecode and Excel lock files are excluded from Git. Bytecode is regenerated automatically.
