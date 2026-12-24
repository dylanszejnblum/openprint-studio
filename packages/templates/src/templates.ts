import type {
  BarcodeBlock,
  ChecklistBlock,
  CodeBlock,
  CreateTemplateInput,
  HeadingBlock,
  ParagraphBlock,
  QrBlock,
  TableBlock,
  Template,
  TemplateBlock,
  TemplateCategory,
  TerminalBlock,
} from "./types";
import { validateTemplate, TemplateValidationError } from "./validate";

const h = (text: string, level: 1 | 2 | 3 = 1): HeadingBlock => ({ type: "heading", text, level });
const para = (text: string): ParagraphBlock => ({ type: "paragraph", text });
const table = (columns: string[], rows: string[][]): TableBlock => ({ type: "table", columns, rows });
const checklist = (items: string[], checked: boolean[] = [], title?: string): ChecklistBlock => ({
  type: "checklist",
  items: items.map((text, index) => ({ text, checked: checked[index] ?? false })),
  ...(title ? { title } : {}),
});
const code = (text: string, language?: string): CodeBlock => ({
  type: "code",
  text,
  ...(language ? { language } : {}),
});
const terminal = (text: string, prompt?: string): TerminalBlock => ({
  type: "terminal",
  text,
  ...(prompt ? { prompt } : {}),
});
const qr = (content: string, label?: string): QrBlock => ({
  type: "qr",
  content,
  ...(label ? { label } : {}),
});
const barcode = (content: string, label?: string, format?: string): BarcodeBlock => ({
  type: "barcode",
  content,
  ...(label ? { label } : {}),
  ...(format ? { format } : {}),
});

export const TEMPLATES: Template[] = [
  // ---------------------------------------------------------------- productivity
  {
    id: "daily-agenda",
    name: "Daily Agenda",
    category: "productivity",
    description: "A single-page plan for the day with time blocks and top priorities.",
    blocks: [
      h("Daily Agenda"),
      { type: "datetime", label: "Date", format: "YYYY-MM-DD" },
      table(
        ["Time", "Focus", "Notes"],
        [
          ["09:00", "Plan the day", "Top three tasks"],
          ["11:00", "Deep work", "Phone away"],
          ["14:00", "Admin", "Inbox and errands"],
          ["16:30", "Wrap up", "Review tomorrow"],
        ],
      ),
      checklist(["Pick three priorities", "Clear the desk", "Send one follow-up"]),
    ],
    placeholderData: { date: "2026-01-15", top_task: "Finish the draft" },
  },
  {
    id: "to-do-list",
    name: "To-Do List",
    category: "productivity",
    description: "A short checklist for the day's tasks.",
    blocks: [
      h("To-Do List"),
      para("Keep it short and finish one thing at a time."),
      checklist(["Finish today's draft", "Reply to the waiting email", "Water the plants", "Tidy the workbench"]),
      { type: "checkbox", label: "Add one small task", checked: false },
    ],
    placeholderData: { first_task: "Finish today's draft" },
  },
  {
    id: "weekly-goals",
    name: "Weekly Goals",
    category: "productivity",
    description: "Goals, metrics, and a small focus chart for the week.",
    blocks: [
      h("Weekly Goals"),
      para("What matters most this week?"),
      table(
        ["Goal", "Metric", "Status"],
        [
          ["Ship prototype", "Demo ready", "In progress"],
          ["Exercise", "3 sessions", "On track"],
          ["Read", "2 chapters", "Not started"],
        ],
      ),
      { type: "chart", title: "Daily focus minutes", values: [30, 45, 20, 60, 50, 0, 0], unit: "min" },
    ],
    placeholderData: { week: "Week 3", goal: "Ship prototype" },
  },
  {
    id: "pomodoro-tracker",
    name: "Pomodoro Tracker",
    category: "productivity",
    description: "Track focused work sessions and short breaks.",
    blocks: [
      h("Pomodoro Tracker"),
      para("Work in 25-minute blocks, then rest for 5."),
      table(
        ["Session", "Task", "Start", "Done"],
        [
          ["1", "Draft outline", "09:00", "09:25"],
          ["2", "Write section", "09:30", "09:55"],
          ["3", "Review notes", "10:00", "10:25"],
          ["4", "Final pass", "10:30", "10:55"],
        ],
      ),
      checklist(["Set a timer", "Silence notifications", "Take the break"]),
    ],
    placeholderData: { pomodoro_length: "25 min" },
  },
  {
    id: "habit-tracker",
    name: "Habit Tracker",
    category: "productivity",
    description: "A weekly grid for marking daily habits.",
    blocks: [
      h("Habit Tracker"),
      para("Mark one box for each day you keep the habit."),
      table(
        ["Habit", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
        [
          ["Walk 20 min", "", "", "", "", "", "", ""],
          ["Drink water", "", "", "", "", "", "", ""],
          ["Read 10 pages", "", "", "", "", "", "", ""],
        ],
      ),
      { type: "checkbox", label: "Week review complete", checked: false },
    ],
    placeholderData: { habit: "Walk 20 min" },
  },
  {
    id: "meeting-notes",
    name: "Meeting Notes",
    category: "productivity",
    description: "Agenda, notes, and action items for a meeting.",
    blocks: [
      h("Meeting Notes"),
      { type: "datetime", label: "Date", format: "YYYY-MM-DD HH:mm" },
      para("Attendees: {{attendees}}"),
      { type: "markdown", text: "## Agenda\n- Review progress\n- Open questions\n- Next steps" },
      checklist(["Share summary", "Assign owners", "Schedule follow-up"]),
    ],
    placeholderData: { attendees: "Alex, Sam, Jordan" },
  },
  {
    id: "shopping-list",
    name: "Shopping List",
    category: "productivity",
    description: "A checklist and estimated prices for the shops.",
    blocks: [
      h("Shopping List"),
      checklist(["Printer paper", "Thermal rolls", "Coffee", "Sticky notes"]),
      table(
        ["Item", "Qty", "Est. Price"],
        [
          ["Printer paper", "2", "$9.00"],
          ["Thermal rolls", "4", "$9.00"],
          ["Coffee", "1", "$12.00"],
          ["Sticky notes", "1", "$3.00"],
        ],
      ),
    ],
    placeholderData: { store: "Corner shop" },
  },
  {
    id: "journal-prompts",
    name: "Journal Prompts",
    category: "productivity",
    description: "Three short journal questions for a ten-minute page.",
    blocks: [
      h("Journal Prompts"),
      { type: "markdown", text: "1. What did you notice today?\n2. What are you grateful for?\n3. What will you carry into tomorrow?" },
      para("Set a timer for ten minutes and keep the pen moving."),
      checklist(["Write without editing", "Note one small win"]),
    ],
    placeholderData: { mood: "curious" },
  },

  // ---------------------------------------------------------------- developer
  {
    id: "git-commit-summary",
    name: "Git Commit Summary",
    category: "developer",
    description: "A compact commit message with changed files and notes.",
    blocks: [
      h("Git Commit Summary"),
      code(
        "feat(printer): add receipt generator\n\n- deterministic seed handling\n- SVG footer metadata\n- tests for maze and sudoku",
        "text",
      ),
      table(
        ["File", "Change", "Notes"],
        [
          ["src/generators.ts", "+120", "New generators"],
          ["test/generators.test.ts", "+80", "Coverage"],
          ["package.json", "+15", "Workspace wiring"],
        ],
      ),
      para("Branch: {{branch}} · Commit: {{sha}}"),
    ],
    placeholderData: { branch: "main", sha: "a1b2c3d" },
  },
  {
    id: "deployment-report",
    name: "Deployment Report",
    category: "developer",
    description: "Deployment status table with a rollback command.",
    blocks: [
      h("Deployment Report"),
      { type: "datetime", label: "Deployed at", format: "YYYY-MM-DD HH:mm" },
      table(
        ["Service", "Version", "Status"],
        [
          ["api", "1.4.2", "Healthy"],
          ["web", "1.4.2", "Healthy"],
          ["worker", "1.4.1", "Rolling"],
        ],
      ),
      para("Rollback command:"),
      code("deploy rollback --to 1.4.1", "bash"),
    ],
    placeholderData: { environment: "production", version: "1.4.2" },
  },
  {
    id: "server-status",
    name: "Server Status",
    category: "developer",
    description: "A quick status board for hosts and services.",
    blocks: [
      h("Server Status"),
      table(
        ["Host", "Uptime", "CPU", "Status"],
        [
          ["web-01", "12d 4h", "18%", "OK"],
          ["api-01", "12d 4h", "34%", "OK"],
          ["db-01", "31d 2h", "52%", "Watch"],
        ],
      ),
      terminal("uptime\nfree -h\ndf -h /", "ops@web-01:~$"),
    ],
    placeholderData: { region: "local" },
  },
  {
    id: "build-results",
    name: "Build Results",
    category: "developer",
    description: "Pipeline steps, results, and durations.",
    blocks: [
      h("Build Results"),
      table(
        ["Step", "Result", "Duration"],
        [
          ["Install", "Pass", "14s"],
          ["Typecheck", "Pass", "9s"],
          ["Tests", "Pass", "22s"],
          ["Bundle", "Pass", "18s"],
        ],
      ),
      code("Build succeeded — 4 steps, 0 warnings", "text"),
      para("Artifact: {{artifact}}"),
    ],
    placeholderData: { artifact: "dist/openprint.zip" },
  },
  {
    id: "api-response",
    name: "API Response",
    category: "developer",
    description: "A sample JSON response with a field reference.",
    blocks: [
      h("API Response"),
      para("GET {{endpoint}} returned 200 OK."),
      code('{\n  "ok": true,\n  "items": 3,\n  "next": null\n}', "json"),
      table(
        ["Field", "Type", "Description"],
        [
          ["ok", "boolean", "Request succeeded"],
          ["items", "number", "Result count"],
          ["next", "string | null", "Cursor"],
        ],
      ),
    ],
    placeholderData: { endpoint: "/v1/jobs" },
  },
  {
    id: "error-report",
    name: "Error Report",
    category: "developer",
    description: "A bug report with stack trace and triage checklist.",
    blocks: [
      h("Error Report"),
      para("Summary: {{summary}}"),
      code(
        "TypeError: cannot read 'content' of undefined\n    at renderTemplate (render.ts:42)\n    at handlePrint (print.ts:17)",
        "text",
      ),
      {
        type: "checklist",
        title: "Triage",
        items: [
          { text: "Reproduce locally", checked: true },
          { text: "Identify root cause", checked: false },
          { text: "Add regression test", checked: false },
        ],
      },
    ],
    placeholderData: { summary: "Print preview is blank when template has no blocks" },
  },
  {
    id: "system-diagnostics",
    name: "System Diagnostics",
    category: "developer",
    description: "Printer checks and a short diagnostics session.",
    blocks: [
      h("System Diagnostics"),
      table(
        ["Check", "Value", "Status"],
        [
          ["Paper sensor", "Loaded", "OK"],
          ["Head temperature", "42 C", "OK"],
          ["Battery", "82%", "OK"],
          ["Firmware", "0.1.0", "Current"],
        ],
      ),
      terminal("openprint diag --all\npaper: ok\nhead: ok\nradio: ok", "$"),
    ],
    placeholderData: { device: "OP-58" },
  },
  {
    id: "network-info",
    name: "Network Info",
    category: "developer",
    description: "Interface addresses and local network details.",
    blocks: [
      h("Network Info"),
      table(
        ["Interface", "Address", "MAC"],
        [
          ["wlan0", "192.168.1.42", "aa:bb:cc:11:22:33"],
          ["usb0", "10.0.0.2", "aa:bb:cc:44:55:66"],
          ["lo", "127.0.0.1", "—"],
        ],
      ),
      code("SSID: Studio-WiFi\nSignal: -54 dBm\nGateway: 192.168.1.1", "text"),
    ],
    placeholderData: { ssid: "Studio-WiFi" },
  },

  // ---------------------------------------------------------------- personal
  {
    id: "birthday-message",
    name: "Birthday Message",
    category: "personal",
    description: "A warm birthday note with a sign-off.",
    blocks: [
      h("Happy Birthday!", 1),
      para(
        "Wishing you a day full of good coffee, easy laughter, and people who make you feel at home. May the year ahead be gentle, surprising, and entirely yours.",
      ),
      { type: "signature", label: "With love", name: "{{sender}}" },
      { type: "divider", style: "dashed" },
    ],
    placeholderData: { sender: "Sam" },
  },
  {
    id: "personal-notes",
    name: "Quick Notes",
    category: "personal",
    description: "A small page for reminders and stray thoughts.",
    blocks: [
      h("Quick Notes"),
      { type: "markdown", text: "- Remember to call the clinic\n- Buy stamps\n- Idea: print a weekly photo strip" },
      { type: "checkbox", label: "Review notes tonight", checked: false },
      { type: "spacer", height: 12 },
    ],
    placeholderData: { note: "Call the clinic" },
  },
  {
    id: "reminders",
    name: "Reminders",
    category: "personal",
    description: "A short checklist with a date and time reminder.",
    blocks: [
      h("Reminders"),
      checklist(["Pack the charger", "Water the plants", "Confirm Friday dinner"]),
      { type: "datetime", label: "Remind me", format: "YYYY-MM-DD HH:mm", value: "2026-01-16 09:00" },
    ],
    placeholderData: { reminder_time: "2026-01-16 09:00" },
  },
  {
    id: "quote-card",
    name: "Quote Card",
    category: "personal",
    description: "A small printable card for a favorite line.",
    blocks: [
      h("A Line for Today", 1),
      para('"Start with a single line and let the page grow."'),
      para("— from the OpenPrint field notes"),
      { type: "spacer", height: 16 },
      { type: "divider", style: "solid" },
    ],
    placeholderData: { quote: "Start with a single line and let the page grow." },
  },
  {
    id: "photo-strip",
    name: "Photo Strip",
    category: "personal",
    description: "Three image frames with captions, sized for a strip print.",
    blocks: [
      h("Photo Strip"),
      { type: "image", alt: "Photo 1", width: 120, caption: "Morning light" },
      { type: "image", alt: "Photo 2", width: 120, caption: "The walk" },
      { type: "image", alt: "Photo 3", width: 120, caption: "Evening desk" },
      para("Print on 58mm thermal paper and trim to fit."),
    ],
    placeholderData: { caption: "Morning light" },
  },
  {
    id: "travel-itinerary",
    name: "Travel Itinerary",
    category: "personal",
    description: "A compact day-by-day travel plan with packing checklist.",
    blocks: [
      h("Travel Itinerary"),
      table(
        ["Day", "Plan", "Notes"],
        [
          ["Fri", "Train out", "Window seat"],
          ["Sat", "Museum", "Book ahead"],
          ["Sun", "Walk the river", "Lunch by the bridge"],
          ["Mon", "Train home", "Evening arrival"],
        ],
      ),
      checklist(["Tickets", "Charger", "Notebook"], [true, false, false], "Packing"),
      { type: "datetime", label: "Departure", format: "YYYY-MM-DD HH:mm" },
    ],
    placeholderData: { destination: "Riverside" },
  },
  {
    id: "boarding-pass-card",
    name: "Boarding Pass Card (SPECIMEN)",
    category: "personal",
    description: "A boarding-pass-inspired card clearly marked SPECIMEN.",
    blocks: [
      h("BOARDING PASS — SPECIMEN", 1),
      para("SPECIMEN — NOT VALID FOR TRAVEL"),
      qr("SPECIMEN-OP-482", "Scan label"),
      barcode("SPECIMENOP482", "Fictional pass code", "CODE128"),
      table(["Passenger", "From", "To", "Seat"], [["J. SAMPLE", "OP1", "PRT", "14C"]]),
      para("This card is a sample layout for printing tests only."),
    ],
    placeholderData: { passenger: "J. SAMPLE", seat: "14C" },
  },

  // ---------------------------------------------------------------- business
  {
    id: "receipt",
    name: "Receipt (Fictional Sample)",
    category: "business",
    description: "A sample receipt layout marked FICTIONAL and not a real transaction.",
    blocks: [
      h("FICTIONAL RECEIPT — SAMPLE", 1),
      para("OpenPrint Sample Mart (SIMULATED)\n123 Paper Lane · Sample City"),
      table(
        ["Item", "Qty", "Price"],
        [
          ["Printer Paper A6", "2", "$9.00"],
          ["Thermal Roll 58mm", "4", "$9.00"],
          ["Sticker Sheet", "1", "$1.80"],
        ],
      ),
      { type: "equation", expression: "$19.80 + $1.58 = $21.38", label: "Subtotal + Tax = Total" },
      barcode("FICTIONAL-SAMPLE-0001", "Fictional transaction code"),
      para("FICTIONAL SAMPLE — NOT A REAL TRANSACTION"),
    ],
    placeholderData: { store_name: "OpenPrint Sample Mart", total: "$21.38" },
  },
  {
    id: "inventory-label",
    name: "Inventory Label",
    category: "business",
    description: "A shelf label with barcode, quantity, and bin lookup QR.",
    blocks: [
      h("Inventory Label"),
      barcode("SKU-0042", "SKU-0042"),
      table(
        ["Field", "Value"],
        [
          ["Item", "Thermal roll 58mm"],
          ["Qty", "24"],
          ["Location", "Shelf B-3"],
        ],
      ),
      qr("inventory:SKU-0042", "Bin lookup"),
    ],
    placeholderData: { sku: "SKU-0042", qty: "24" },
  },
  {
    id: "asset-label",
    name: "Asset Label",
    category: "business",
    description: "A durable asset tag with ID, owner, and last check date.",
    blocks: [
      h("Asset Label"),
      barcode("AST-0017", "Asset ID", "CODE39"),
      table(
        ["Field", "Value"],
        [
          ["Item", "Label printer"],
          ["Owner", "Studio desk"],
          ["Assigned", "2026-01-15"],
        ],
      ),
      { type: "datetime", label: "Last checked", format: "YYYY-MM-DD" },
    ],
    placeholderData: { asset_id: "AST-0017" },
  },
  {
    id: "order-summary",
    name: "Order Summary",
    category: "business",
    description: "Order lines, total, and lookup QR for packing slips.",
    blocks: [
      h("Order Summary"),
      para("Order {{order_id}} · {{customer}}"),
      table(
        ["Item", "Qty", "Price"],
        [
          ["Thermal paper", "2", "$12.00"],
          ["Sticker rolls", "1", "$8.00"],
          ["Shipping", "—", "$4.50"],
        ],
      ),
      { type: "equation", expression: "12.00 + 8.00 + 4.50 = 24.50", label: "Total" },
      qr("order:{{order_id}}", "Order lookup"),
    ],
    placeholderData: { order_id: "ORD-1001", customer: "Sample Customer" },
  },
  {
    id: "qr-payment-label",
    name: "QR Payment Label",
    category: "business",
    description: "A sample QR payment label that states it is not a payment request.",
    blocks: [
      h("QR Payment Label — SAMPLE", 1),
      para("SAMPLE LABEL — NOT A PAYMENT REQUEST"),
      qr("sample://pay/OPENPRINT-DEMO", "Scan to demo"),
      table(
        ["Field", "Value"],
        [
          ["Reference", "OPENPRINT-DEMO"],
          ["Amount", "$0.00"],
          ["Status", "Sample only"],
        ],
      ),
    ],
    placeholderData: { reference: "OPENPRINT-DEMO" },
  },
  {
    id: "product-label",
    name: "Product Label",
    category: "business",
    description: "A small product label with barcode, specs, and print date.",
    blocks: [
      h("Product Label"),
      para("{{product_name}}"),
      barcode("5901234123457", "5901234123457", "EAN13"),
      table(
        ["Spec", "Value"],
        [
          ["Size", "58 mm"],
          ["Roll length", "4 m"],
          ["Type", "Thermal"],
        ],
      ),
      { type: "datetime", label: "Printed", format: "YYYY-MM-DD" },
    ],
    placeholderData: { product_name: "Thermal Paper Roll" },
  },
  {
    id: "shipping-reference",
    name: "Shipping Reference — SAMPLE",
    category: "business",
    description: "A sample shipping reference slip with a fictional tracking barcode.",
    blocks: [
      h("Shipping Reference — SAMPLE", 1),
      para("SAMPLE REFERENCE — NOT A REAL SHIPMENT"),
      table(
        ["Field", "Value"],
        [
          ["Reference", "SHP-2026-0042"],
          ["From", "Sample Depot"],
          ["To", "Test Street 1"],
          ["Service", "Standard"],
        ],
      ),
      barcode("SHPSAMPLE20260042", "Sample tracking code", "CODE128"),
    ],
    placeholderData: { reference: "SHP-2026-0042" },
  },
  {
    id: "equipment-tag",
    name: "Equipment Tag",
    category: "business",
    description: "An equipment tag with asset QR and inspection checklist.",
    blocks: [
      h("Equipment Tag"),
      table(
        ["Field", "Value"],
        [
          ["Device", "Printer A"],
          ["Serial", "OP-0058-0042"],
          ["Owner", "Print lab"],
        ],
      ),
      qr("equipment:OP-0058-0042", "Asset record"),
      checklist(["Inspect cable", "Clean head", "Log check"], [true, false, false]),
    ],
    placeholderData: { serial: "OP-0058-0042" },
  },

  // ---------------------------------------------------------------- creative
  {
    id: "mini-newspaper",
    name: "Mini Newspaper (SAMPLE)",
    category: "creative",
    description: "A tiny sample newspaper page with headline, story, and image frame.",
    blocks: [
      h("THE DAILY SPECIMEN", 1),
      para("SAMPLE EDITION — FICTIONAL CONTENT"),
      { type: "divider", style: "solid" },
      h("Local Studio Prints a Tiny Paper", 2),
      para(
        "A small printer hummed through the night, producing a newspaper no one had to fold. Neighbors reported a pleasant smell of warm paper and quiet industry.",
      ),
      para("In other news: a cat slept on a stack of forms and was praised for efficiency."),
      { type: "image", alt: "Tiny newspaper illustration", caption: "Specimen front page" },
      para("SAMPLE EDITION — FICTIONAL CONTENT · NOT REAL NEWS"),
    ],
    placeholderData: { headline: "Local Studio Prints a Tiny Paper" },
  },
  {
    id: "zine",
    name: "Mini Zine",
    category: "creative",
    description: "A one-page foldable zine with notes, sketch, and margin doodle.",
    blocks: [
      h("Mini Zine"),
      { type: "markdown", text: "## This issue\n- A note on small things\n- One sketch\n- A question to carry" },
      para("Fold along the dashed line and staple the spine."),
      { type: "image", alt: "Zine cover sketch", width: 120 },
      {
        type: "freehand",
        label: "Margin doodle",
        strokes: [
          [
            { x: 0, y: 0 },
            { x: 20, y: 12 },
            { x: 40, y: 4 },
          ],
        ],
      },
      { type: "html", html: '<div class="callout"><strong>Cut here</strong> — keep the edge straight.</div>' },
    ],
    placeholderData: { issue: "No. 1" },
  },
  {
    id: "poetry-strip",
    name: "Poetry Strip",
    category: "creative",
    description: "A narrow strip for a short poem with a dedication line.",
    blocks: [
      h("Poetry Strip", 1),
      para(
        "The morning arrives in short dashes.\nA sheet of paper holds its breath.\nSomewhere a tiny motor hums a scale.\nThe margin keeps what the sentence drops.",
      ),
      { type: "divider", style: "dotted" },
      { type: "signature", label: "For", name: "{{reader}}" },
    ],
    placeholderData: { reader: "A friend" },
  },
  {
    id: "generative-art-prompt",
    name: "Generative Art Prompt",
    category: "creative",
    description: "A short art prompt with seed parameters and steps.",
    blocks: [
      h("Generative Art Prompt"),
      para("Draw three overlapping circles, then repeat the pattern four times with a small shift."),
      code("seed: {{seed}}\npalette: black on white\nshapes: circles, lines, squares\ncount: 18", "yaml"),
      checklist(["Sketch one warm-up panel", "Try a mirrored version", "Sign and date the strip"]),
    ],
    placeholderData: { seed: "4821" },
  },
  {
    id: "botanical-illustration",
    name: "Botanical Illustration",
    category: "creative",
    description: "A plant study sheet with drawing notes and a parts table.",
    blocks: [
      h("Botanical Illustration"),
      para(
        "A sturdy stem with paired oval leaves and a small cluster of four-petal flowers. Draw light guide lines first, then darken the stem.",
      ),
      { type: "image", alt: "Leaf study placeholder", width: 140, caption: "Study of a wild herb" },
      table(
        ["Part", "Note"],
        [
          ["Stem", "Single line, slight curve"],
          ["Leaves", "Paired, pointed tips"],
          ["Flowers", "Four petals, center dot"],
        ],
      ),
    ],
    placeholderData: { plant_name: "Wild herb" },
  },
  {
    id: "vintage-technical-diagram",
    name: "Vintage Technical Diagram",
    category: "creative",
    description: "An old-plate style diagram with excerpt, figure, and equation.",
    blocks: [
      h("Vintage Technical Diagram — Plate IV", 2),
      {
        type: "pdf_excerpt",
        title: "Field Manual of Paper Mechanisms",
        page: 12,
        text: "The feed roller engages the paper against the platen. A spring maintains steady pressure while the motor turns the gear train.",
      },
      { type: "image", alt: "Diagram of a feed roller", width: 180 },
      { type: "equation", expression: "F = μ · N", label: "Friction at the platen" },
      para("SAMPLE PLATE — FOR PRINT TESTS"),
    ],
    placeholderData: { plate: "IV" },
  },
  {
    id: "museum-object-label",
    name: "Museum Object Label",
    category: "creative",
    description: "An object label with accession details and record QR.",
    blocks: [
      h("Museum Object Label"),
      para("Small Label Printer, Model OP-58\nStudio collection, circa 2026\nThermal print on paper"),
      table(
        ["Field", "Detail"],
        [
          ["Accession", "OP.2026.001"],
          ["Medium", "Plastic, metal, paper"],
          ["On view", "Gallery 2, Case B"],
        ],
      ),
      qr("museum:OP.2026.001", "Object record"),
    ],
    placeholderData: { accession: "OP.2026.001" },
  },
  {
    id: "trading-card",
    name: "Trading Card",
    category: "creative",
    description: "A collectible-style card with portrait, stats, and rules text.",
    blocks: [
      h("Trading Card — The Paper Keeper", 2),
      { type: "image", alt: "Card portrait", width: 120 },
      table(
        ["Stat", "Value"],
        [
          ["Steady Hand", "7"],
          ["Ink Well", "9"],
          ["Patience", "8"],
          ["Mystery", "4"],
        ],
      ),
      para("When printed, draw one extra card and read it twice."),
      { type: "html", html: "<p><em>Rare · Studio Edition</em></p>" },
    ],
    placeholderData: { card_name: "The Paper Keeper" },
  },
  {
    id: "mini-comic",
    name: "Mini Comic",
    category: "creative",
    description: "A two-panel mini comic layout with captions.",
    blocks: [
      h("Mini Comic"),
      { type: "image", alt: "Panel 1: a tiny printer wakes up", width: 140 },
      para("Panel 1: The printer wakes in a quiet room."),
      { type: "image", alt: "Panel 2: a long strip of paper curls out", width: 140 },
      para("Panel 2: A long strip curls onto the desk. The cat investigates."),
      { type: "divider", style: "dashed" },
      para("THE END — SAMPLE STRIP"),
    ],
    placeholderData: { title: "The Printer Wakes" },
  },
];

export function listTemplates(category?: TemplateCategory): Template[] {
  return category ? TEMPLATES.filter((template) => template.category === category) : TEMPLATES.slice();
}

export function getTemplate(id: string): Template | undefined {
  return TEMPLATES.find((template) => template.id === id);
}

function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug.slice(0, 80) : "template";
}

function uniqueId(base: string): string {
  const existing = new Set(TEMPLATES.map((template) => template.id));
  if (!existing.has(base)) return base;
  let suffix = 2;
  while (existing.has(`${base}-${suffix}`)) suffix++;
  return `${base}-${suffix}`;
}

export function createTemplate(input: CreateTemplateInput): Template {
  if (!input || typeof input !== "object") {
    throw new TemplateValidationError("Template input must be an object");
  }
  if (typeof input.name !== "string" || input.name.trim().length === 0) {
    throw new TemplateValidationError("Template name is required");
  }
  let id: string;
  if (input.id !== undefined) {
    if (typeof input.id !== "string" || input.id.trim().length === 0) {
      throw new TemplateValidationError("Template id must be a non-empty string");
    }
    if (getTemplate(input.id)) {
      throw new TemplateValidationError(`Template id already exists: ${input.id}`);
    }
    id = input.id;
  } else {
    id = uniqueId(slugify(input.name));
  }
  const candidate: Template = {
    id,
    name: input.name,
    category: input.category,
    description: typeof input.description === "string" ? input.description : "Custom template",
    blocks: input.blocks,
    ...(input.placeholderData !== undefined ? { placeholderData: input.placeholderData } : {}),
  };
  const template = validateTemplate(candidate);
  TEMPLATES.push(template);
  return template;
}

export function duplicateTemplate(id: string, newName?: string): Template {
  const source = getTemplate(id);
  if (!source) {
    throw new Error(`Template not found: ${id}`);
  }
  const clone = JSON.parse(JSON.stringify(source)) as Template;
  clone.id = uniqueId(`${source.id}-copy`);
  clone.name = typeof newName === "string" && newName.trim().length > 0 ? newName.trim() : `${source.name} (copy)`;
  const template = validateTemplate(clone);
  TEMPLATES.push(template);
  return template;
}

export function exportTemplate(template: Template): string {
  validateTemplate(template);
  return JSON.stringify(template, null, 2);
}

export function searchTemplates(query: string): Template[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return listTemplates();
  return TEMPLATES.filter((template) => {
    const haystack = `${template.id} ${template.name} ${template.category} ${template.description} ${JSON.stringify(template.blocks)} ${JSON.stringify(template.placeholderData ?? {})}`;
    return haystack.toLowerCase().includes(needle);
  });
}

export function block<T extends TemplateBlock["type"]>(
  type: T,
  props: Omit<Extract<TemplateBlock, { type: T }>, "type">,
): Extract<TemplateBlock, { type: T }> {
  return { type, ...props } as unknown as Extract<TemplateBlock, { type: T }>;
}
