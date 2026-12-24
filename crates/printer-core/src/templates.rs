//! Built-in print templates (composition block documents) and JSON import validation.

use crate::render::render_composition;
use crate::render_inputs::{RenderError, RenderOptions, RenderedContent};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Template {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub description: String,
    pub blocks: Vec<Value>,
    #[serde(default = "default_true")]
    pub editable: bool,
}

fn default_true() -> bool {
    true
}

fn heading(text: &str) -> Value {
    json!({"type": "heading", "text": text, "level": 1})
}
fn heading2(text: &str) -> Value {
    json!({"type": "heading", "text": text, "level": 2})
}
fn paragraph(text: &str) -> Value {
    json!({"type": "paragraph", "text": text})
}
fn divider() -> Value {
    json!({"type": "divider"})
}
fn spacer(height: u32) -> Value {
    json!({"type": "spacer", "height": height})
}
fn table(columns: &[&str], rows: Vec<Vec<&str>>) -> Value {
    json!({"type": "table", "columns": columns, "rows": rows})
}
fn checklist(items: &[&str]) -> Value {
    json!({"type": "checklist", "items": items.iter().map(|s| json!({"text": s, "checked": false})).collect::<Vec<_>>()})
}
fn checkbox(label: &str, checked: bool) -> Value {
    json!({"type": "checkbox", "label": label, "checked": checked})
}
pub fn list_templates() -> Vec<Template> {
    vec![
        Template {
            id: "daily-planner".into(),
            name: "Daily Planner".into(),
            category: "Productivity".into(),
            description: "One-page day plan with priorities, schedule and notes.".into(),
            editable: true,
            blocks: vec![
                heading("{{title}}"),
                paragraph("{{date}}"),
                divider(),
                heading2("Top 3 priorities"),
                checklist(&["1. ", "2. ", "3. "]),
                spacer(8),
                heading2("Schedule"),
                table(&["TIME", "TASK"], vec![vec!["09:00", " "], vec!["12:00", " "], vec!["15:00", " "], vec!["18:00", " "]]),
                divider(),
                heading2("Notes"),
                paragraph("{{notes}}"),
            ],
        },
        Template {
            id: "todo-list".into(),
            name: "To-Do List".into(),
            category: "Productivity".into(),
            description: "Simple checkbox task list.".into(),
            editable: true,
            blocks: vec![
                heading("{{title}}"),
                paragraph("{{date}}"),
                divider(),
                checklist(&["{{task1}}", "{{task2}}", "{{task3}}", "{{task4}}", "{{task5}}"]),
                spacer(12),
                checkbox("Reviewed at end of day", false),
            ],
        },
        Template {
            id: "weekly-review".into(),
            name: "Weekly Review".into(),
            category: "Productivity".into(),
            description: "Wins, challenges and next-week focus.".into(),
            editable: true,
            blocks: vec![
                heading("Weekly Review"),
                paragraph("Week of {{date}}"),
                divider(),
                heading2("Wins"),
                paragraph("{{wins}}"),
                heading2("Challenges"),
                paragraph("{{challenges}}"),
                heading2("Next week"),
                checklist(&["Focus 1", "Focus 2", "Focus 3"]),
            ],
        },
        Template {
            id: "meeting-notes".into(),
            name: "Meeting Notes".into(),
            category: "Productivity".into(),
            description: "Agenda, attendees, decisions and action items.".into(),
            editable: true,
            blocks: vec![
                heading("{{title}}"),
                paragraph("{{date}}"),
                divider(),
                table(&["ATTENDEES", "ROLES"], vec![vec!["", ""], vec!["", ""], vec!["", ""]]),
                heading2("Agenda"),
                checklist(&["Agenda item", "Agenda item", "Agenda item"]),
                heading2("Decisions"),
                paragraph("{{decisions}}"),
                heading2("Action items"),
                table(&["OWNER", "ACTION", "DUE"], vec![vec!["", "", ""], vec!["", "", ""]]),
            ],
        },
        Template {
            id: "habit-tracker".into(),
            name: "Habit Tracker".into(),
            category: "Productivity".into(),
            description: "Weekly habit grid.".into(),
            editable: true,
            blocks: vec![
                heading("Habit Tracker"),
                paragraph("Week of {{date}}"),
                divider(),
                table(&["HABIT", "M", "T", "W", "T", "F", "S", "S"], vec![vec!["", " ", " ", " ", " ", " ", " ", " "], vec!["", " ", " ", " ", " ", " ", " ", " "], vec!["", " ", " ", " ", " ", " ", " ", " "], vec!["", " ", " ", " ", " ", " ", " ", " "]]),
            ],
        },
        Template {
            id: "grocery-list".into(),
            name: "Grocery List".into(),
            category: "Productivity".into(),
            description: "Checklist shopping list grouped by aisle.".into(),
            editable: true,
            blocks: vec![
                heading("Grocery List"),
                paragraph("{{date}}"),
                divider(),
                heading2("Produce"),
                checklist(&["Fruit", "Vegetables", "Herbs"]),
                heading2("Pantry"),
                checklist(&["Grains", "Beans", "Snacks"]),
                heading2("Other"),
                paragraph("{{notes}}"),
            ],
        },
        Template {
            id: "packing-list".into(),
            name: "Packing List".into(),
            category: "Productivity".into(),
            description: "Travel packing checklist.".into(),
            editable: true,
            blocks: vec![
                heading("Packing List"),
                paragraph("Trip: {{destination}}"),
                divider(),
                checklist(&["Documents", "Chargers", "Clothes", "Toiletries", "Snacks"]),
                spacer(8),
                checkbox("Checked luggage weight", false),
            ],
        },
        Template {
            id: "bug-report".into(),
            name: "Bug Report".into(),
            category: "Developer".into(),
            description: "Reproduction steps, expected and actual results.".into(),
            editable: true,
            blocks: vec![
                heading("BUG: {{title}}"),
                paragraph("Severity: {{severity}}\nEnvironment: {{environment}}"),
                divider(),
                heading2("Steps to reproduce"),
                paragraph("1. {{step1}}\n2. {{step2}}\n3. {{step3}}"),
                heading2("Expected"),
                paragraph("{{expected}}"),
                heading2("Actual"),
                paragraph("{{actual}}"),
            ],
        },
        Template {
            id: "code-review-checklist".into(),
            name: "Code Review Checklist".into(),
            category: "Developer".into(),
            description: "Checklist for reviewing a pull request.".into(),
            editable: true,
            blocks: vec![
                heading("Code Review: {{title}}"),
                paragraph("PR: {{url}}"),
                divider(),
                checklist(&["Correctness", "Tests", "Edge cases", "Readability", "Performance", "Security"]),
                spacer(8),
                heading2("Comments"),
                paragraph("{{comments}}"),
            ],
        },
        Template {
            id: "api-reference-card".into(),
            name: "API Reference Card".into(),
            category: "Developer".into(),
            description: "Compact endpoint reference card.".into(),
            editable: true,
            blocks: vec![
                heading("{{method}} {{path}}"),
                paragraph("{{description}}"),
                divider(),
                heading2("Parameters"),
                table(&["NAME", "TYPE", "REQUIRED"], vec![vec!["", "", ""], vec!["", "", ""]]),
                heading2("Example"),
                json!({"type": "code", "content": "{{example}}"}),
            ],
        },
        Template {
            id: "sprint-board".into(),
            name: "Sprint Board".into(),
            category: "Developer".into(),
            description: "Backlog / doing / done columns.".into(),
            editable: true,
            blocks: vec![
                heading("Sprint {{sprint}}"),
                paragraph("{{date}}"),
                divider(),
                table(&["TODO", "DOING", "DONE"], vec![vec!["", "", ""], vec!["", "", ""], vec!["", "", ""], vec!["", "", ""]]),
            ],
        },
        Template {
            id: "incident-postmortem".into(),
            name: "Incident Postmortem".into(),
            category: "Developer".into(),
            description: "Timeline, impact, root cause and follow-ups.".into(),
            editable: true,
            blocks: vec![
                heading("Incident: {{title}}"),
                paragraph("Date: {{date}}\nDuration: {{duration}}"),
                divider(),
                heading2("Impact"),
                paragraph("{{impact}}"),
                heading2("Timeline"),
                paragraph("{{timeline}}"),
                heading2("Root cause"),
                paragraph("{{root_cause}}"),
                heading2("Follow-ups"),
                checklist(&["Follow-up 1", "Follow-up 2"]),
            ],
        },
        Template {
            id: "deployment-checklist".into(),
            name: "Deployment Checklist".into(),
            category: "Developer".into(),
            description: "Pre- and post-deploy steps.".into(),
            editable: true,
            blocks: vec![
                heading("Deploy: {{service}} {{version}}"),
                paragraph("{{date}}"),
                divider(),
                heading2("Before"),
                checklist(&["Tests green", "Backup taken", "Changelog updated", "Rollback plan ready"]),
                heading2("After"),
                checklist(&["Smoke test passed", "Metrics normal", "Announce shipped"]),
            ],
        },
        Template {
            id: "git-cheatsheet".into(),
            name: "Git Cheatsheet".into(),
            category: "Developer".into(),
            description: "Common git commands card.".into(),
            editable: true,
            blocks: vec![
                heading("Git Cheatsheet"),
                divider(),
                json!({"type": "code", "content": "git status\ngit add -p\ngit commit -m \"msg\"\ngit switch -c feature\ngit pull --rebase\ngit log --oneline -10"}),
                spacer(8),
                paragraph("{{notes}}"),
            ],
        },
        Template {
            id: "journal-page".into(),
            name: "Journal Page".into(),
            category: "Personal".into(),
            description: "Dated journal page with prompts.".into(),
            editable: true,
            blocks: vec![
                heading("Journal"),
                paragraph("{{date}}"),
                divider(),
                paragraph("Today I noticed...\n\n\n\nOne thing I appreciate...\n\n\n\nTomorrow I will...\n\n"),
                spacer(8),
                checkbox("Mood check-in", false),
            ],
        },
        Template {
            id: "gratitude-log".into(),
            name: "Gratitude Log".into(),
            category: "Personal".into(),
            description: "Three things to be grateful for.".into(),
            editable: true,
            blocks: vec![
                heading("Gratitude"),
                paragraph("{{date}}"),
                divider(),
                checklist(&["Grateful for...", "Grateful for...", "Grateful for..."]),
                spacer(8),
                paragraph("{{notes}}"),
            ],
        },
        Template {
            id: "morning-routine".into(),
            name: "Morning Routine".into(),
            category: "Personal".into(),
            description: "Checklist for a calm start.".into(),
            editable: true,
            blocks: vec![
                heading("Good Morning"),
                paragraph("{{date}}"),
                divider(),
                checklist(&["Water", "Stretch", "Plan top 3", "Deep work block", "Inbox review"]),
                spacer(8),
                paragraph("One intention: {{intention}}"),
            ],
        },
        Template {
            id: "contacts-card".into(),
            name: "Contacts Card".into(),
            category: "Personal".into(),
            description: "Contact details with QR code.".into(),
            editable: true,
            blocks: vec![
                heading("{{name}}"),
                paragraph("{{role}}\n{{phone}}\n{{email}}"),
                divider(),
                json!({"type": "qr", "content": "{{qr_content}}"}),
            ],
        },
        Template {
            id: "recipe-card".into(),
            name: "Recipe Card".into(),
            category: "Personal".into(),
            description: "Ingredients and steps card.".into(),
            editable: true,
            blocks: vec![
                heading("{{title}}"),
                paragraph("Serves {{servings}} — {{time}}"),
                divider(),
                heading2("Ingredients"),
                checklist(&["Ingredient 1", "Ingredient 2", "Ingredient 3", "Ingredient 4"]),
                heading2("Steps"),
                paragraph("1. {{step1}}\n2. {{step2}}\n3. {{step3}}"),
            ],
        },
        Template {
            id: "wishlist".into(),
            name: "Wishlist".into(),
            category: "Personal".into(),
            description: "Items to buy or save for.".into(),
            editable: true,
            blocks: vec![
                heading("Wishlist"),
                divider(),
                table(&["ITEM", "PRICE", "PRIORITY"], vec![vec!["", "", ""], vec!["", "", ""], vec!["", "", ""], vec!["", "", ""]]),
                spacer(8),
                paragraph("Budget: {{budget}}"),
            ],
        },
        Template {
            id: "invoice".into(),
            name: "Invoice".into(),
            category: "Business".into(),
            description: "Simple invoice with line items and total.".into(),
            editable: true,
            blocks: vec![
                heading("INVOICE {{number}}"),
                paragraph("From: {{from}}\nTo: {{to}}\nDate: {{date}}"),
                divider(),
                table(&["DESCRIPTION", "QTY", "RATE", "AMOUNT"], vec![vec!["", "", "", ""], vec!["", "", "", ""], vec!["", "", "", ""]]),
                divider(),
                paragraph("TOTAL: {{total}}"),
                spacer(8),
                paragraph("{{notes}}"),
            ],
        },
        Template {
            id: "receipt".into(),
            name: "Receipt".into(),
            category: "Business".into(),
            description: "Sample receipt layout for testing.".into(),
            editable: true,
            blocks: vec![
                heading("{{store}}"),
                paragraph("{{address}}\n{{date}}"),
                divider(),
                table(&["ITEM", "QTY", "AMOUNT"], vec![vec!["", "", ""], vec!["", "", ""], vec!["", "", ""]]),
                divider(),
                paragraph("TOTAL: {{total}}\nPAID: {{payment}}"),
                json!({"type": "barcode", "content": "{{code}}"}),
            ],
        },
        Template {
            id: "business-card".into(),
            name: "Business Card".into(),
            category: "Business".into(),
            description: "Compact business card with QR.".into(),
            editable: true,
            blocks: vec![
                heading("{{name}}"),
                paragraph("{{title}}\n{{company}}"),
                divider(),
                paragraph("{{phone}}\n{{email}}\n{{website}}"),
                json!({"type": "qr", "content": "{{qr_content}}"}),
            ],
        },
        Template {
            id: "expense-tracker".into(),
            name: "Expense Tracker".into(),
            category: "Business".into(),
            description: "Monthly expense table.".into(),
            editable: true,
            blocks: vec![
                heading("Expenses — {{month}}"),
                divider(),
                table(&["DATE", "CATEGORY", "AMOUNT"], vec![vec!["", "", ""], vec!["", "", ""], vec!["", "", ""], vec!["", "", ""], vec!["", "", ""]]),
                spacer(8),
                paragraph("TOTAL: {{total}}\nBUDGET: {{budget}}"),
            ],
        },
        Template {
            id: "timesheet".into(),
            name: "Timesheet".into(),
            category: "Business".into(),
            description: "Weekly hours log.".into(),
            editable: true,
            blocks: vec![
                heading("Timesheet"),
                paragraph("{{name}} — week of {{date}}"),
                divider(),
                table(&["DAY", "START", "END", "HOURS"], vec![vec!["MON", "", "", ""], vec!["TUE", "", "", ""], vec!["WED", "", "", ""], vec!["THU", "", "", ""], vec!["FRI", "", "", ""]]),
                spacer(8),
                paragraph("TOTAL HOURS: {{total}}"),
            ],
        },
        Template {
            id: "shipping-label".into(),
            name: "Shipping Label".into(),
            category: "Business".into(),
            description: "Address label with barcode.".into(),
            editable: true,
            blocks: vec![
                heading("SHIPPING LABEL"),
                divider(),
                heading2("TO"),
                paragraph("{{to_name}}\n{{to_address}}"),
                heading2("FROM"),
                paragraph("{{from_name}}\n{{from_address}}"),
                divider(),
                json!({"type": "barcode", "content": "{{tracking}}"}),
                paragraph("Tracking: {{tracking}}"),
            ],
        },
        Template {
            id: "quote-card".into(),
            name: "Quote Card".into(),
            category: "Creative".into(),
            description: "Large centered quote with attribution.".into(),
            editable: true,
            blocks: vec![
                json!({"type": "equation", "content": "\"{{quote}}\""}),
                json!({"type": "paragraph", "text": "— {{author}}"}),
                spacer(12),
                divider(),
                json!({"type": "paragraph", "text": "{{caption}}"}),
            ],
        },
        Template {
            id: "story-starter".into(),
            name: "Story Starter".into(),
            category: "Creative".into(),
            description: "Writing prompt card.".into(),
            editable: true,
            blocks: vec![
                heading("Story Starter"),
                paragraph("{{prompt}}"),
                divider(),
                json!({"type": "code", "content": "\n\n\n\n\n\n"}),
                paragraph("{{date}}"),
            ],
        },
        Template {
            id: "poster".into(),
            name: "Event Poster".into(),
            category: "Creative".into(),
            description: "Bold event poster with QR.".into(),
            editable: true,
            blocks: vec![
                json!({"type": "heading", "text": "{{title}}", "level": 1}),
                json!({"type": "paragraph", "text": "{{subtitle}}"}),
                divider(),
                json!({"type": "paragraph", "text": "{{date}}\n{{location}}"}),
                spacer(16),
                json!({"type": "qr", "content": "{{qr_content}}"}),
                json!({"type": "paragraph", "text": "{{footer}}"}),
            ],
        },
        Template {
            id: "word-search".into(),
            name: "Word List".into(),
            category: "Creative".into(),
            description: "Word list/labels sheet.".into(),
            editable: true,
            blocks: vec![
                heading("{{title}}"),
                divider(),
                checklist(&["{{word1}}", "{{word2}}", "{{word3}}", "{{word4}}", "{{word5}}", "{{word6}}"]),
                spacer(8),
                paragraph("{{notes}}"),
            ],
        },
    ]
}

pub fn get_template(id: &str) -> Result<Template, String> {
    list_templates()
        .into_iter()
        .find(|t| t.id == id)
        .ok_or_else(|| format!("Unknown template: {}", id))
}

fn substitute_string(input: &str, params: &Value) -> String {
    let mut out = input.to_string();
    if let Value::Object(map) = params {
        for (k, v) in map {
            let placeholder = format!("{{{{{}}}}}", k);
            if out.contains(&placeholder) {
                let replacement = match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                out = out.replace(&placeholder, &replacement);
            }
        }
    }
    // Leave unresolved placeholders visible as underscores for blanks.
    let re = regex::Regex::new(r"\{\{[a-zA-Z0-9_\- ]+\}\}").unwrap();
    re.replace_all(&out, "__________").to_string()
}

fn substitute_value(value: &Value, params: &Value) -> Value {
    match value {
        Value::String(s) => Value::String(substitute_string(s, params)),
        Value::Array(arr) => Value::Array(arr.iter().map(|v| substitute_value(v, params)).collect()),
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                out.insert(k.clone(), substitute_value(v, params));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

pub fn render_template(id: &str, params: &Value, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let template = get_template(id).map_err(RenderError::NotFound)?;
    let mut params = params.clone();
    if !params.is_object() {
        params = json!({});
    }
    if params.get("date").is_none() {
        if let Value::Object(map) = &mut params {
            map.insert("date".into(), json!(chrono::Local::now().format("%Y-%m-%d").to_string()));
        }
    }
    let blocks: Vec<Value> = template.blocks.iter().map(|b| substitute_value(b, &params)).collect();
    let content = render_composition(&json!({ "blocks": blocks }), options)?;
    Ok(content)
}

const MAX_TEMPLATE_BYTES: usize = 1024 * 1024;
const MAX_TEMPLATE_BLOCKS: usize = 200;

/// Validate and import a template JSON string with size and block caps.
pub fn import_template(json_text: &str) -> Result<Template, RenderError> {
    if json_text.len() > MAX_TEMPLATE_BYTES {
        return Err(RenderError::LimitExceeded(format!(
            "Template JSON exceeds {} bytes",
            MAX_TEMPLATE_BYTES
        )));
    }
    let value: Value = serde_json::from_str(json_text)
        .map_err(|e| RenderError::InvalidInput(format!("Invalid template JSON: {}", e)))?;
    let template: Template = serde_json::from_value(value)
        .map_err(|e| RenderError::InvalidInput(format!("Invalid template schema: {}", e)))?;
    if template.id.trim().is_empty() {
        return Err(RenderError::InvalidInput("Template id is required".into()));
    }
    if template.name.trim().is_empty() {
        return Err(RenderError::InvalidInput("Template name is required".into()));
    }
    if template.blocks.is_empty() {
        return Err(RenderError::InvalidInput("Template must have at least one block".into()));
    }
    if template.blocks.len() > MAX_TEMPLATE_BLOCKS {
        return Err(RenderError::LimitExceeded(format!(
            "Template has {} blocks; maximum is {}",
            template.blocks.len(),
            MAX_TEMPLATE_BLOCKS
        )));
    }
    const ALLOWED: &[&str] = &[
        "heading", "paragraph", "text", "markdown", "html", "code", "terminal", "table", "chart", "qr",
        "barcode", "image", "divider", "checkbox", "checklist", "signature", "datetime", "spacer", "equation",
        "preformatted", "bitmap",
    ];
    for (i, block) in template.blocks.iter().enumerate() {
        let obj = block
            .as_object()
            .ok_or_else(|| RenderError::InvalidInput(format!("Block {} must be an object", i)))?;
        let kind = obj
            .get("type")
            .and_then(|v| v.as_str())
            .ok_or_else(|| RenderError::InvalidInput(format!("Block {} is missing a type", i)))?;
        if !ALLOWED.contains(&kind) {
            return Err(RenderError::InvalidInput(format!("Block {} has unsupported type '{}'", i, kind)));
        }
    }
    Ok(template)
}
