// Every workbench stylesheet, imported first, in the exact order of the single-bundle build before pages
// were code-split (measured from Vite's output). The cascade is order-sensitive: lazy pages must not move
// their CSS after the global overrides. Add a new stylesheet here where its module is imported.
// Theme tokens first: every stylesheet below refers to them (light and dark values).
import './tokens.css';
import './login.css';
import './workspace.css';
import './column-widths.css';
import './masters.css';
import './packaging-dimensions.css';
import './product-grades.css';
import './customers.css';
import './warehouse-cost.css';
import './pkg-pricing.css';
import './npd.css';
import './sample-tracking.css';
import './work-status.css';
import './overview.css';
import './view-trail.css';
import './load-planning.css';
import './item-stage-summary.css';
import './administrator.css';
import './opportunity-changes.css';
import './local-ai.css';
import './tcb-calculator.css';
import './tcb-review-layout.css';
import './opportunity-losses.css';
import './packaging-summary.css';
import './opportunity-testing-layout.css';
import './style.css';
import './opportunities.css';
import './compact.css';
import './professional-workspace.css';
import './workspace-refinements.css';
import './editor-typography.css';
import './attachments.css';
// ofi theme layer: sidebar, logo, headings, focus, stage chips.
import './theme.css';
// Last layer on purpose: Opportunity editor field sizing.
import './entry-sizing.css';
