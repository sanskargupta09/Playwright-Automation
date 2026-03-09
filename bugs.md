# Deployment Panel — Bug Report

> Environment: `https://entpstock.posist.biz` | Instance: `posistentp_sanskar2500` → Fine Dine → Delhi
> Tested: 2026-03-08

---

## Menu Management

### Charges — Create Charges

| # | Bug | Severity |
|---|-----|----------|
| C-01 | Form field labels `isDynamicCharge` and `isMandatoryCharge` are raw camelCase variable names — should be "Is Dynamic Charge" / "Is Mandatory Charge" | Low |
| C-02 | Table column header `isDynamic` is raw camelCase — should be "Is Dynamic" | Low |
| C-03 | "Detail" column shows raw format like `(fixed)` for the dynamic charge (value is empty because dynamic charges have no fixed value) — should show "N/A" or "Dynamic" instead of a blank `(fixed)` | Medium |
| C-04 | No search/filter on the charges table — hard to navigate as list grows | Low |
| C-05 | No confirmation dialog when deleting a charge — delete is immediate and irreversible | High |

### Charges — Assign Charges To Tabs

| # | Bug | Severity |
|---|-----|----------|
| ACT-01 | Table has no header row — no column label for the charge name column or tab name columns; only the inline cell text identifies tab names | Medium |
| ACT-02 | Toast message says "Charges applied on Tab" regardless of whether charges are being assigned or unassigned — message should reflect the action taken | Low |
| ACT-03 | No "Save All" / bulk save option — each charge row requires a separate Assign button click | Low |

### Charges — Assign Taxes to Charges

| # | Bug | Severity |
|---|-----|----------|
| ATC-01 | Same as ACT-01: table has no header row | Medium |
| ATC-02 | Same as ACT-02: toast says "Charges applied on Tab" — wrong, should say something like "Taxes assigned to Charge" | Medium |
| ATC-03 | No "Save All" / bulk save option | Low |

---

### Day Sessions

| # | Bug | Severity |
|---|-----|----------|
| DS-01 | Column header inconsistency: "From:" uses capital F with trailing colon; "to:" uses lowercase t with trailing colon — should be "From" / "To" (consistent title case, no colon) | Low |
| DS-02 | Edit and Delete action columns have no header label (empty `<th>`) — should be labelled "Actions" or similar | Low |
| DS-03 | Form label for end time reads lowercase "to" while the start time reads "From" — inconsistent casing | Low |
| DS-04 | Create button is enabled even when Session Name is blank — submitting with empty name causes a server error instead of a client-side validation message | High |
| DS-05 | Time picker uses plain text inputs with no min/max validation — entering invalid values (e.g. hour=99) is accepted silently | Medium |
| DS-06 | No overlap detection — two sessions can be created with the same or overlapping time range without any warning | Medium |

---

### Complimentary Head

| # | Bug | Severity |
|---|-----|----------|
| CH-01 | Edit and Delete action columns have no header label (empty `<th>`) | Low |
| CH-02 | Red bulk "Delete" button is always visible and clickable even when no rows are selected — clicking it with nothing selected causes an unexpected error or no feedback | High |
| CH-03 | No success/failure feedback (toast) after editing a head name — save is silent | Medium |
| CH-04 | No toast after individual row delete — user gets no confirmation that deletion succeeded | Medium |
| CH-05 | Import section is rendered using an `<alert>` ARIA role, which is semantically incorrect for a static UI panel — should be a `<section>` or `<div>` | Low |

---

### Locations

| # | Bug | Severity |
|---|-----|----------|
| L-01 | Edit and Delete action columns have no header label (empty `<th>`) | Low |
| L-02 | Clicking the edit icon does NOT update an existing location — it only pre-fills the form, and clicking Create creates a **new duplicate entry**. There is no actual update flow for locations. | High |
| L-03 | No toast or confirmation after deleting a location | Medium |
| L-04 | No validation to prevent creating duplicate location names | Medium |

---

### BTC (Business-to-Corporate)

| # | Bug | Severity |
|---|-----|----------|
| BTC-01 | Field label shows raw camelCase `uniqueIdentificationNumber` — should be "Unique Identification Number" | Low |
| BTC-02 | "Import Companies Details" panel auto-opens every time the BTC page is loaded — it should be collapsed by default and only opened on demand | Medium |
| BTC-03 | Import panel uses an `<alert>` ARIA role — semantically incorrect | Low |
| BTC-04 | Column header `companyCode` is raw camelCase — should be "Company Code" | Low |
| BTC-05 | At least one employee with a non-blank name is required to create a company, but the form shows no indicator that the Employees section is mandatory — the Create button stays disabled only because of other blank required fields, and the employee validation error only appears after submit attempt | High |
| BTC-06 | "View Employees" button label is not descriptive in context — clicking it on any row opens a dialog, but there is no tooltip or visual affordance explaining what it does | Low |

---

### Employees (Staff)

| # | Bug | Severity |
|---|-----|----------|
| E-01 | Section heading reads "Employees Staff" — redundant second word; should be just "Employees" | Low |
| E-02 | Table column header "fingerprint" is all-lowercase — should be "Fingerprint" | Low |
| E-03 | Passcode column in the table is always blank — passcodes not displayed even though stored | Medium |
| E-04 | Form uses "Save" button for both Create and Edit — should be "Create" for new records | Low |
| E-05 | Employee Code field is disabled in edit mode — cannot correct a code typo without deleting and recreating | Medium |
| E-06 | No search/filter on the employees table | Low |

---

### Predefined Comments

| # | Bug | Severity |
|---|-----|----------|
| PC-01 | Edit and Delete action columns have no header label | Low |
| PC-02 | Edit and Delete actions are `<generic>` divs, not `<button>` elements — inaccessible | Medium |
| PC-03 | "Applicable On" values in the table show raw internal keys with trailing comma: `void,` `reprint,` `smartMessage,` `kotReprint,` `charges,` — should be human-readable labels without the trailing comma | High |
| PC-04 | "Kot" checkbox label uses inconsistent capitalisation — should be "KOT" to match the rest of the app | Low |
| PC-05 | The "Create" button has no disabled state — submitting with blank Comment triggers a server error instead of client validation | Medium |
| PC-06 | No success toast after creating a comment (inconsistent with other sections) | Low |

---

### Disabled Tabs

| # | Bug | Severity |
|---|-----|----------|
| DT-01 | Page heading reads "Disable Tabs" but sidebar label reads "Disabled Tabs" — inconsistent naming | Low |
| DT-02 | "Deactive" is a misspelling — should be "Deactivate" in the description text | Low |
| DT-02 | Delete button is always visible alongside Save — no confirmation dialog before delete, and it is unclear what "Delete" deletes (the entire config or selected items) | High |
| DT-03 | The outlet-level disabled tabs selector and the instance-wise table both lack Save confirmation feedback (no toast on save) | Medium |
| DT-04 | Tab items in the outlet-level list use `javascript:;` as href on their remove links — these should use proper button elements, not anchor tags with JavaScript pseudo-URLs | Low |

---

### Dynamic Pricing

| # | Bug | Severity |
|---|-----|----------|
| DP-01 | **Page renders completely blank** — no content, no error message, no loading indicator. Entire section is broken. | Critical |

---

### Default Offer

| # | Bug | Severity |
|---|-----|----------|
| DO-01 | "Save Default Offer" is a plain styled `<div>` with a click handler, not a `<button>` — inaccessible to keyboard/screen reader users | Low |
| DO-02 | No feedback after saving (no toast confirming the default offer was set) | Medium |
| DO-03 | The current saved default offer is not pre-selected in the dropdown on page load — user cannot tell what is currently configured | High |

---

## Billing Settings

### General

| # | Bug | Severity |
|---|-----|----------|
| BS-01 | Extremely long flat list of ~60 checkboxes with no grouping, search, or filtering — very poor UX for large settings lists | Medium |
| BS-02 | Several setting labels use inconsistent casing and abbreviations: "Seperate" (misspelling — should be "Separate"), "Re Print" (should be "Reprint"), "KOT" vs "Kot" mixed throughout | Low |
| BS-03 | The "Update" button is a plain `<div>` with cursor-pointer, not a `<button>` element — inaccessible | Low |
| BS-04 | No feedback toast after clicking Update — user cannot confirm save succeeded | Medium |
| BS-05 | Inline sub-options (e.g. checkboxes under "Manager Permission On", "No punch Of Item/Discount after Print") remain enabled/visible even when their parent checkbox is unchecked — should be hidden or disabled when parent is off | Medium |

---

## Print KDS

### General / Parent Nav

| # | Bug | Severity |
|---|-----|----------|
| PKD-01 | Sub-menu item `kds_bumpbar_config` is a raw snake_case internal identifier — should be "KDS Bumpbar Config" or similar | Low |
| PKD-02 | Sub-menu item `kds dispatcher screens` uses all-lowercase with no capitalisation — should be "KDS Dispatcher Screens" | Low |
| PKD-03 | Clicking the "Print Kds" parent nav item loads the **Support section content** instead of Print KDS content — wrong section displayed | Critical |

---

### Print KDS — Stations

| # | Bug | Severity |
|---|-----|----------|
| PKD-S-01 | Column headers `isProductionStation`, `referenceStation`, `Print_Item wise_KOT` are raw camelCase/snake_case identifiers — should be human-readable labels | High |
| PKD-S-02 | Edit and Delete action column headers are empty (no label) | Low |
| PKD-S-03 | Edit, Delete, and Categories action elements are `<generic>` divs, not `<button>` elements — inaccessible | Medium |
| PKD-S-04 | Form label `isProductionStation` in the create/edit form is a raw camelCase variable name | Low |
| PKD-S-05 | No delete confirmation dialog — deletion is immediate and irreversible | High |

---

### Print KDS — Items→Stations

| # | Bug | Severity |
|---|-----|----------|
| PKD-IS-01 | Second column header (station assignment) is empty — no label on the station selection column | Low |
| PKD-IS-02 | Save/map button label is `map_stations` (raw snake_case) — should be "Save" or "Map Stations" | Medium |
| PKD-IS-03 | No success toast or confirmation after clicking `map_stations` — user has no feedback that changes saved | High |
| PKD-IS-04 | Menu contains dirty test data items: `hdffhy`, `,asjnd`, `zxcvbnm,.`, `a`, `b`, `c` — data quality issue in production environment | Medium |

---

### Print KDS — Items→ KPS Stations

| # | Bug | Severity |
|---|-----|----------|
| PKD-IKPS-01 | All station dropdowns are `[disabled]` — **entire page is read-only**, no KPS station can be assigned | Critical |
| PKD-IKPS-02 | Second column header (station assignment) is empty — same as Items→Stations | Low |
| PKD-IKPS-03 | Save button label is `map_stations` (raw snake_case) — same issue as Items→Stations | Medium |
| PKD-IKPS-04 | Same dirty test data items present (`hdffhy`, `,asjnd`, `zxcvbnm,.`) | Medium |

---

### Print KDS — Production→Stations

| # | Bug | Severity |
|---|-----|----------|
| PKD-PS-01 | Table body is completely empty despite categories and items loading (console: `stations: Array(0)`) — no production stations configured, but page shows no empty-state message explaining this | High |
| PKD-PS-02 | Save button label is `map_stations` (raw snake_case) | Medium |

---

### Print KDS — Instance Print

| # | Bug | Severity |
|---|-----|----------|
| PKD-IP-01 | Page heading rendered as `Instance<->Print` — `<->` is an internal code symbol, not user-friendly text; should be "Instance Print" | Medium |
| PKD-IP-02 | "Save" button for "Assign Printer To Station Instance Wise" section is a `<generic>` div, not a `<button>` — inaccessible | Medium |
| PKD-IP-03 | None of the printer dropdowns contain any printer options (only "Select Station Printer") — no empty-state guidance | High |
| PKD-IP-04 | Console logs internal debug variable names in production: `tabwise`, `ttt`, `printinstances`, `instancePrintersStation 1` | Medium |
| PKD-IP-05 | "Assign Printer To Station Tabwise Instance Wise" section title is a `<generic>` div, not a heading — inconsistent structure | Low |

---

### Print KDS — Print Settings

| # | Bug | Severity |
|---|-----|----------|
| PKD-PRTS-01 | All setting rows are `<generic>` divs — checkboxes lack proper `<label>` element associations (inaccessible) | Medium |
| PKD-PRTS-02 | "Update" save button is a `<generic>` div, not a `<button>` — inaccessible | Medium |
| PKD-PRTS-03 | "FingerPrint Server" setting is listed under Print Settings — misplaced, unrelated to printing | Medium |
| PKD-PRTS-04 | ~20 settings shown in a flat unsorted list with no grouping or sections — overwhelming UX | Low |
| PKD-PRTS-05 | `EPSON Printer IP` is used as a checkbox label — misleading (the checkbox enables EPSON, the IP field is separate but unlabeled) | Medium |

---

### Print KDS — Kot Settings

| # | Bug | Severity |
|---|-----|----------|
| PKD-KOT-01 | Setting label "KOT Print Settings" (checkbox) has the same name as the page — the label is likely a leaked internal key | High |
| PKD-KOT-02 | "Enable Seperate Punch Item in KOT" — "Seperate" is misspelled; should be "Separate" (appears twice) | Low |
| PKD-KOT-03 | "Print kot with bill" — inconsistent capitalisation (KOT vs kot) | Low |
| PKD-KOT-04 | ~45 settings in a flat unsorted list with no grouping — overwhelming UX | Low |
| PKD-KOT-05 | All setting wrappers are `<generic>` divs — same inaccessibility as Print Settings | Medium |
| PKD-KOT-06 | Save button ("Update") is a `<generic>` div (shared panel issue) | Medium |

---

### Print KDS — Bill Settings

| # | Bug | Severity |
|---|-----|----------|
| PKD-BS-01 | ~80 settings in a completely flat, ungrouped list — extremely overwhelming | High |
| PKD-BS-02 | "Move ZATCA QR to Foooter" — triple-o typo; should be "Footer" | Low |
| PKD-BS-03 | "Seperate Food Liquor" / "Hide Food Liquor Total in Seperate Bill" — "Seperate" should be "Separate" (multiple occurrences) | Low |
| PKD-BS-04 | "GEC Store ID", "Enable Sinube export", "Enable DORA Fiscal Integration" — unexplained internal/third-party acronyms with no context | Medium |
| PKD-BS-05 | Fingerprint settings (`Enable FingerPrint`, `Finger Print Session Time`) are misplaced in Bill Settings | Medium |
| PKD-BS-06 | "Hide out of stock from Item Menu" is misplaced in Bill Settings — belongs in Menu Settings | Medium |
| PKD-BS-07 | "No of Days Consecutive Clock-In Allowed" is misplaced in Bill Settings — belongs in HR/Attendance settings | Medium |
| PKD-BS-08 | All setting wrappers are `<generic>` divs — same inaccessibility as other settings panels | Medium |
| PKD-BS-09 | "Enable Variant Item" is misplaced in Bill Settings | Medium |

---

### Print KDS — Kds Settings

| # | Bug | Severity |
|---|-----|----------|
| PKD-KDSS-01 | Sidebar label "Kds Settings" vs page heading "KDS Settings" — inconsistent capitalisation | Low |
| PKD-KDSS-02 | "Trigger MFR via KDS" — "MFR" is an unexplained acronym | Medium |
| PKD-KDSS-03 | Color and Font fields are plain textboxes with no color picker / font selector — users must type raw CSS values | Medium |
| PKD-KDSS-04 | "Wait time screen background color" uses inconsistent capitalisation vs "Waiting time …" labels | Low |
| PKD-KDSS-05 | All setting wrappers are `<generic>` divs — same inaccessibility issues | Medium |

---

### Print KDS — Kds Colour Codes

| # | Bug | Severity |
|---|-----|----------|
| PKD-CC-01 | Mixed spelling: sidebar/heading uses "Colour" (UK), form field label uses "Color" (US) — pick one | Low |
| PKD-CC-02 | Create button is disabled by default with no hint text explaining what field must be filled | Medium |
| PKD-CC-03 | Sound checkbox has no label text — inaccessible | High |
| PKD-CC-04 | Form labels are plain `<generic>` divs, not `<label>` elements | Medium |
| PKD-CC-05 | Empty table has no empty-state message | Low |

---

### Print KDS — KDS Images

| # | Bug | Severity |
|---|-----|----------|
| PKD-IMG-01 | Row label "screen_saver" is raw snake_case — should be "Screen Saver" | Low |
| PKD-IMG-02 | No image preview for Background Image and Logo rows (Customer Display rows have previews but Background/Logo do not) — inconsistent | Medium |
| PKD-IMG-03 | No Save/Upload button visible — no clear submission mechanism after choosing a file | High |
| PKD-IMG-04 | Table uses no `<thead>` — no column headers for the file upload table | Low |

---

### Print KDS — KDS Stages

| # | Bug | Severity |
|---|-----|----------|
| PKD-STG-01 | Sidebar label "KDS Stages" vs page heading "KDS Production Stage" — inconsistent naming | Low |
| PKD-STG-02 | Column header "Is Initital stage" — double typo: "Initital" should be "Initial"; "stage" should be capitalised | Medium |
| PKD-STG-03 | "Next stage" column header — inconsistent capitalisation (should be "Next Stage") | Low |
| PKD-STG-04 | Empty table with no empty-state message or "Add Stage" guidance text | Low |

---

### Print KDS — kds_bumpbar_config

| # | Bug | Severity |
|---|-----|----------|
| PKD-BBC-01 | Sidebar label "kds_bumpbar_config" and page heading "kdsBumpbarConfig" are raw identifiers — should be "KDS Bumpbar Configuration" | High |
| PKD-BBC-02 | Table has no column headers — the key assignment input column is completely unlabeled | Medium |
| PKD-BBC-03 | All action key identifiers are raw snake_case: `bump_print`, `next_page`, `previous_page`, `hard_refresh`, `select_kot`, `close_kot`, `modal_up`, `modal_down`, `item_bump` — should be human-readable | High |
| PKD-BBC-04 | Rows 1–10 all have identical description "(Bump the order on specified position)" — no way to distinguish which position | Medium |
| PKD-BBC-05 | No placeholder / hint text in textboxes to indicate expected key code format | Medium |
| PKD-BBC-06 | "SAVE" button is all-caps — inconsistent with other "Save" buttons in the panel | Low |

---

### Print KDS — kds dispatcher screens

| # | Bug | Severity |
|---|-----|----------|
| PKD-DS-01 | Sidebar label "kds dispatcher screens" is all-lowercase — should be "KDS Dispatcher Screens" | Low |
| PKD-DS-02 | Page heading is `<h4>` — wrong heading level for a page-level title; should be `<h1>` or `<h2>` | Low |
| PKD-DS-03 | Third column header is empty (unnamed action column) | Low |
| PKD-DS-04 | Empty table with no empty-state message | Low |
| PKD-DS-05 | No "Add" button to create new dispatcher screens | High |

---

## User Settings

| # | Bug | Severity |
|---|-----|----------|
| US-01 | Column header "Roles Permissions" is missing a slash — should be "Roles / Permissions" | Low |
| US-02 | Two rows show "Show Premissions" (misspelled) — should be "Show Permissions" | Medium |
| US-03 | One user row shows `createdBy: vsg` rendered inline inside the First Name cell — internal metadata is leaking into the UI | High |
| US-04 | The current user row is labelled "me" in the # column instead of a number — inconsistent with other rows which show "1", "2" etc. | Low |
| US-05 | Form label `maxShiftHours` is a raw camelCase variable name — should be "Max Shift Hours" | Low |
| US-06 | Role checkboxes are rendered as `<h4>` heading elements — semantically incorrect, headings should not be used for interactive form labels | Medium |
| US-07 | Role name "Cloud Kitche" is truncated — should be "Cloud Kitchen" | Medium |
| US-08 | Role name "Baatender" is misspelled — should be "Bartender" | Medium |
| US-09 | Import Users section uses `<alert>` ARIA role — semantically incorrect (same pattern as BTC and Complimentary Head) | Low |
| US-10 | `sync_fingerprint_data` button label is a raw internal identifier — should be human-readable, e.g. "Sync Fingerprint Data" | Low |
| US-11 | Password field has no show/hide toggle | Low |
| US-12 | The "Mark User Inactive/Active" column has no controls shown for the first (current) user row — inconsistent with other rows | Medium |

---

## Online Order

| # | Bug | Severity |
|---|-----|----------|
| OO-01 | "Settings" sub-menu item is a plain `<li>` text node with no link — it is not clickable and appears to be a stale/orphaned menu item | Medium |
| OO-02 | No content loads when clicking the Online Order parent nav item — must click a sub-item | Low |

---

## Table Settings

| # | Bug | Severity |
|---|-----|----------|
| TS-01 | Table names for tables 20–40 in the T2 instance are set to single alphabet letters (`m`, `q`, `w`, `e`, `r`, `t`, `y`... through the keyboard layout) and one is "12222" — **existing data corruption from manual testing**; no input validation to prevent non-meaningful table names | High |
| TS-02 | Edit/delete action buttons inside each table name row have **no accessible label** (empty `<button>` with only an icon) — inaccessible to screen readers | Medium |
| TS-03 | "Save", "Export Tables", and "Export All Tables" actions are plain `<div>` elements with click handlers, not `<button>` elements — inaccessible | Low |
| TS-04 | No validation to prevent duplicate table names within the same tab type | Medium |

---

## Reporting Settings

| # | Bug | Severity |
|---|-----|----------|
| RS-01 | No content loads when clicking the Reporting Settings parent nav item — must click a sub-item to see content (no default landing sub-section) | Low |

---

## Other Integrations

| # | Bug | Severity |
|---|-----|----------|
| OI-01 | No content loads on clicking the "Other Integrations" parent nav item — must click a sub-item | Low |

---

## Prepaid Card Settings

| # | Bug | Severity |
|---|-----|----------|
| PCS-01 | No content loads on clicking the "Prepaid Card Settings" parent nav item — must click a sub-item | Low |

---

## SMS Settings

| # | Bug | Severity |
|---|-----|----------|
| SMS-01 | SMS template assignment uses a drag-and-drop interface with no keyboard alternative — inaccessible | Medium |
| SMS-02 | "Balance Sms:" label appears in the heading area with no value shown — the SMS credit balance is blank (either not loaded or the feature is broken) | High |
| SMS-03 | The "Drop Here" zone and "Drag Number From Here" label are rendered as table rows inside a `<table>` — semantically wrong, these are not data rows | Low |
| SMS-04 | Some templates have no spaces between placeholders and words (e.g. `Dear%name% your order`) — malformed default content that would send broken SMS messages | High |

---

## WhatsApp Settings

| # | Bug | Severity |
|---|-----|----------|
| WA-01 | Page shows "You don't have permission to view this panel." — but the section is still visible in the sidebar navigation for this user role, with no indication it's restricted | Medium |

---

## Currency / Country Code

| # | Bug | Severity |
|---|-----|----------|
| CC-01 | "Currency Denominations" section shows "You don't have the permission to access this." — but again the section header is still visible with no access indicator in the nav | Medium |
| CC-02 | Import panel uses `<alert>` ARIA role — same pattern issue as other sections | Low |
| CC-03 | Country list includes `option "land Islands :"` — truncated country name (should be "Åland Islands") and the code value is empty | Medium |
| CC-04 | Country list includes `option "Antarctica : null"` — code is literally "null" (not a valid phone code) | Medium |
| CC-05 | "Save Currency" and "Save Country Code" are plain `<div>` elements, not `<button>` elements — inaccessible | Low |
| CC-06 | The Settlement Multi Currency section has a "Delete all" button with no confirmation dialog | High |

---

## Feedback Settings

| # | Bug | Severity |
|---|-----|----------|
| FS-01 | No content loads on clicking the "Feedback Settings" parent nav item — must click a sub-item | Low |

---

## TabWise Settings

| # | Bug | Severity |
|---|-----|----------|
| TW-01 | No content loads on clicking the "TabWise Settings" parent nav item — must click a sub-item | Low |
| TW-02 | Sub-item labels "SMS Setting" and "Billing Setting" are singular — inconsistent with the rest of the app which uses plural "Settings" | Low |

---

## QMS Settings

| # | Bug | Severity |
|---|-----|----------|
| QMS-01 | No content loads on clicking the "QMS Settings" parent nav item — must click a sub-item | Low |
| QMS-02 | Sub-menu item has the same name "QMS Settings" as the parent — confusing and redundant | Low |

---

## Support

| # | Bug | Severity |
|---|-----|----------|
| SUP-01 | Edit/Delete column header is empty (no label) | Low |
| SUP-02 | Edit/Delete action buttons are labelled "Left Align" — wrong label, this is a button rendering bug where the icon tooltip is being used as the accessible name | Critical |
| SUP-03 | One phone number is stored and displayed as `2.3423512345134562e+33` — a very large number that got converted to scientific notation, indicating no phone number validation and a data type issue (number field used instead of string) | High |
| SUP-04 | No success toast after creating a contact | Low |

---

## Instance Wise Setting

| # | Bug | Severity |
|---|-----|----------|
| IWS-01 | Extremely long flat list of ~50 terminal/device ID fields with no grouping or search — very poor UX | Medium |
| IWS-02 | Field label `Payphi tillNo` uses mixed casing and abbreviation — should be "Payphi Till No" | Low |
| IWS-03 | Field label `Phonepe Static Qr Qr_Id` contains mixed underscore/space and duplicated "Qr" — should be "PhonePe Static QR ID" | Low |
| IWS-04 | `SRB Pos id`, `FBR Pos id`, `PRA Pos id` all use inconsistent casing — "Pos id" should be "POS ID" | Low |
| IWS-05 | No save confirmation toast after clicking Save | Medium |

---

## CCP Setting

| # | Bug | Severity |
|---|-----|----------|
| CCP-01 | Column header "Add Opertional Timings" is misspelled — should be "Add Operational Timings" | Low |
| CCP-02 | The "Update" action is a plain `<div>` element, not a `<button>` — inaccessible | Low |
| CCP-03 | No save confirmation toast after clicking Update | Medium |

---

## PPS (Production Planning System)

| # | Bug | Severity |
|---|-----|----------|
| PPS-01 | Section name "PPS" in sidebar is a raw abbreviation with no tooltip or expanded label explaining what it stands for | Low |
| PPS-02 | Sub-links "Forcasting Plan" and "Today's Forcasting" both misspell "Forecasting" | Medium |
| PPS-03 | The `select_items` button inside the categories table uses a raw internal identifier as its label | Low |

---

## Tip Management

| # | Bug | Severity |
|---|-----|----------|
| TIP-01 | Page shows "You don't have the permission to access this." — but section is still visible in the sidebar with no access indicator | Medium |
| TIP-02 | Console shows `TypeError: Cannot read properties of null` on page load — JavaScript error triggered even for restricted users | High |

---

## Create Table Layout

| # | Bug | Severity |
|---|-----|----------|
| CTL-01 | Clicking "Create Table Layout" navigates away to a **completely different app** at `/createDiningStructure` — it breaks the deployment panel context entirely, taking the user to a different page with a different top navigation (Billing, Expenses, Customers, etc.) | High |
| CTL-02 | 21 font decode warnings on the Create Table Layout page — custom fonts are corrupt or invalid | Low |
| CTL-03 | `ReferenceError: openDatabase is not defined` console error on load — Web SQL deprecated/unavailable in modern browsers | Medium |

---

## Zatca 2

| # | Bug | Severity |
|---|-----|----------|
| Z2-01 | Field label "Commericial Registation Number" has two typos — should be "Commercial Registration Number" | Medium |
| Z2-02 | No validation feedback shown inline for required fields — all fields appear optional until Save is attempted | Medium |

---

## Zatca Invoice Push Panel

| # | Bug | Severity |
|---|-----|----------|
| ZIP-01 | Date range picker defaults to today's date but shows no results and gives no empty-state message — blank screen with no guidance | Medium |
| ZIP-02 | Section title is "Zatca Invoice Panel" in the content area but "Zatca Invoice Push Panel" in the sidebar — inconsistent naming | Low |

---

## CX Panel

| # | Bug | Severity |
|---|-----|----------|
| CX-01 | Section heading `created_devices` is a raw internal identifier — should be "Created Devices" or "Registered Devices" | Low |
| CX-02 | `TypeError: Cannot read properties of null` console error on load | High |

---

## kds_screen

| # | Bug | Severity |
|---|-----|----------|
| KDS-01 | Sidebar label `kds_screen` is a raw snake_case internal identifier — should be "KDS Screens" | Low |
| KDS-02 | Last column header in the table is empty (no label) | Low |

---

## kitchen_flows

| # | Bug | Severity |
|---|-----|----------|
| KF-01 | Sidebar label `kitchen_flows` is a raw snake_case internal identifier — should be "Kitchen Flows" | Low |

---

## kitchen_summary

| # | Bug | Severity |
|---|-----|----------|
| KS-01 | Sidebar label `kitchen_summary` is a raw snake_case internal identifier — should be "Kitchen Summary" | Low |
| KS-02 | Empty state message says "Please mark items as Kitchen Summary items at the brand first and sync" — no link or button to navigate to where this is done; dead-end for the user | Medium |

---

## Kitchen mirror Group

| # | Bug | Severity |
|---|-----|----------|
| KMG-01 | Sidebar label "Kitchen mirror Group" has inconsistent casing — "mirror" should be capitalised ("Kitchen Mirror Group") | Low |
| KMG-02 | Delete column header is empty (no label) | Low |
| KMG-03 | Two textboxes both have placeholder "Name" — the first is for Group Name, the second for Mirror Screen Name; they are indistinguishable without labels | Medium |

---

## custom_tips

| # | Bug | Severity |
|---|-----|----------|
| CT-01 | Sidebar label `custom_tips` is a raw snake_case internal identifier — should be "Custom Tips" | Low |
| CT-02 | Page shows "You don't have the permission to use this" — but the item is visible in sidebar with no access indicator | Medium |
| CT-03 | Permission error message wording is inconsistent: elsewhere says "You don't have the permission to **access** this", here says "You don't have the permission to **use** this" | Low |

---

## Global / Cross-Cutting Bugs

| # | Bug | Severity |
|---|-----|----------|
| G-01 | **195 JavaScript console errors on page load** — predominantly `Mixed Content` errors from `socket.io2.js` attempting HTTP connections from an HTTPS page. This indicates the WebSocket/real-time layer is completely broken. | Critical |
| G-02 | Multiple sections use `<alert>` ARIA role for static import/export UI panels (BTC, Complimentary Head, User Settings) — `role="alert"` is for dynamic live announcements, not static containers | Low |
| G-03 | Multiple action buttons throughout the app are implemented as `<div>` or `<generic>` elements with click handlers instead of semantic `<button>` elements — keyboard navigation and screen reader accessibility is broken across the board | Medium |
| G-04 | Inconsistent capitalisation of section and column headers throughout: mix of Title Case, camelCase, ALLCAPS, and lowercase | Low |
| G-05 | No breadcrumb or page title update when navigating between sub-sections — the browser tab always shows "Posist" and the URL never changes (all routing is hash/state-based with no URL updates) | Low |
| G-06 | Print KDS sidebar label is "Print Kds" — "Kds" should be all-caps "KDS" | Low |
