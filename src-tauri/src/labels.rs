//! Validation for per-download categories and tags. Labels are metadata only.

const MAX_CATEGORY_CHARS: usize = 40;
const MAX_TAG_CHARS: usize = 32;
const MAX_TAGS: usize = 20;

fn clean(value: &str) -> Result<String, String> {
    if value.chars().any(char::is_control) {
        return Err("Labels cannot contain line breaks or control characters.".into());
    }
    Ok(value.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// Trim, validate and de-duplicate a job's labels without touching anything else on the job.
pub fn normalize_labels(category: &str, tags: &[String]) -> Result<(String, Vec<String>), String> {
    let category = clean(category)?;
    if category.chars().count() > MAX_CATEGORY_CHARS {
        return Err(format!("A category can be at most {MAX_CATEGORY_CHARS} characters."));
    }
    if tags.len() > MAX_TAGS {
        return Err(format!("A download can have at most {MAX_TAGS} tags."));
    }
    let mut clean_tags: Vec<String> = Vec::new();
    for raw in tags {
        let tag = clean(raw)?;
        if tag.is_empty() {
            continue;
        }
        if tag.chars().count() > MAX_TAG_CHARS {
            return Err(format!("A tag can be at most {MAX_TAG_CHARS} characters."));
        }
        if !clean_tags.iter().any(|existing| existing.to_lowercase() == tag.to_lowercase()) {
            clean_tags.push(tag);
        }
    }
    Ok((category, clean_tags))
}

/// Use an existing spelling when the person types a category in different casing.
pub fn canonical_category(value: &str, existing: &[String]) -> String {
    existing
        .iter()
        .find(|name| name.to_lowercase() == value.to_lowercase())
        .cloned()
        .unwrap_or_else(|| value.to_string())
}

#[cfg(test)]
mod tests {
    use super::{canonical_category, normalize_labels};

    #[test]
    fn labels_are_trimmed_and_blank_tags_dropped() {
        let (category, tags) = normalize_labels("  Work   stuff  ", &["  urgent ".into(), "".into(), "   ".into()]).unwrap();
        assert_eq!(category, "Work stuff");
        assert_eq!(tags, vec!["urgent"]);
    }

    #[test]
    fn tags_dedupe_case_insensitively_keeping_first_spelling() {
        let (_, tags) = normalize_labels("", &["Urgent".into(), "urgent".into(), "later".into()]).unwrap();
        assert_eq!(tags, vec!["Urgent", "later"]);
    }

    #[test]
    fn labels_reject_control_characters_and_overlong_values() {
        assert!(normalize_labels("a\nb", &[]).is_err());
        assert!(normalize_labels(&"x".repeat(41), &[]).is_err());
        assert!(normalize_labels("", &["x".repeat(33)]).is_err());
        let many: Vec<String> = (0..21).map(|i| format!("tag {i}")).collect();
        assert!(normalize_labels("", &many).is_err());
        assert!(normalize_labels("", &vec!["ok".to_string(); 20]).is_ok());
    }

    #[test]
    fn existing_category_spelling_is_used() {
        let existing = vec!["Work".into(), "Study".into()];
        assert_eq!(canonical_category("work", &existing), "Work");
        assert_eq!(canonical_category("Personal", &existing), "Personal");
    }
}
