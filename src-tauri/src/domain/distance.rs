// 長い検索語の挿入削除距離は O(NP) 法で求める。編集回数が増える前に閾値を確認する。
fn onp(a: &str, b: &str, cutoff: f32) -> Option<usize> {
    let bytes = a.len().max(b.len()) as f32;
    let mut a: Vec<_> = a.chars().collect();
    let mut b: Vec<_> = b.chars().collect();
    if a.len() > b.len() {
        std::mem::swap(&mut a, &mut b);
    }
    let delta = (b.len() - a.len()) as isize;
    let offset = a.len() as isize + 1;
    let mut fp = vec![-1isize; a.len() + b.len() + 3];
    let mut p = 0;
    loop {
        let edits = (delta + 2 * p) as usize;
        if 1.0 - edits as f32 / bytes <= cutoff {
            return None;
        }
        for k in (-p..delta).chain((delta..=delta + p).rev()) {
            let i = (k + offset) as usize;
            let mut y = (fp[i - 1] + 1).max(fp[i + 1]);
            let mut x = (y - k) as usize;
            while x < a.len() && (y as usize) < b.len() && a[x] == b[y as usize] {
                x += 1;
                y += 1;
            }
            fp[i] = y;
        }
        if fp[b.len() + 1] == b.len() as isize {
            return Some(edits);
        }
        p += 1;
    }
}

/// 同じ検索語で複数の作品名を照合する。閾値を超えないと確定した時点で負の無限大を返せる。
pub(super) fn scorer(term: &str) -> impl Fn(&str, f32) -> f32 + '_ {
    let m = term.chars().count();
    let mut masks = [[0u128; 128]; 3];
    // Unicode の21ビットを7ビットずつに分け、3つとも一致した位置だけを残す。
    let parts = |c: char| [c as usize & 127, (c as usize >> 7) & 127, c as usize >> 14];
    for (i, c) in term.chars().take(128).enumerate() {
        for (mask, part) in masks.iter_mut().zip(parts(c)) {
            mask[part] |= 1 << i;
        }
    }
    move |name, cutoff| {
        let n = name.chars().count();
        // 距離は文字単位、従来のスコアの分母は UTF-8 のバイト数。
        let score = |d: usize| 1.0 - d as f32 / term.len().max(name.len()) as f32;
        if score(m.abs_diff(n)) <= cutoff {
            return f32::NEG_INFINITY;
        }
        if m > 128 {
            return onp(term, name, cutoff).map_or(f32::NEG_INFINITY, score);
        }

        // ビット並列LCS。行の増加位置の個数が最長共通部分列の長さ。
        let mut row = 0u128;
        for c in name.chars() {
            let [lo, mid, hi] = parts(c);
            let hits = masks[0][lo] & masks[1][mid] & masks[2][hi];
            let x = row | hits;
            row = x & !x.wrapping_sub((row << 1) | 1);
        }
        score(m + n - 2 * row.count_ones() as usize)
    }
}

pub fn get_comparable_distance(a: &str, b: &str) -> f32 {
    scorer(a)(b, f32::NEG_INFINITY)
}

pub fn find_nearest<'a>(key: &str, list: &'a [(String, String)]) -> (Option<&'a str>, f32) {
    let compare = scorer(key);
    let mut best = (None, 0.0);
    for (name, value) in list {
        let score = compare(name, best.1);
        if score > best.1 {
            best = (Some(value.as_str()), score);
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edits(a: &str, b: &str) -> usize {
        onp(a, b, f32::NEG_INFINITY).unwrap()
    }

    #[test]
    fn test_onp() {
        assert_eq!(edits("abc", "abcdef"), 3);
        assert_eq!(edits("abc", "ab"), 1);
        assert_eq!(edits("abc", "abc"), 0);
    }

    #[test]
    fn test_onp_empty_strings() {
        assert_eq!(edits("", ""), 0);
        assert_eq!(edits("", "abc"), 3);
        assert_eq!(edits("abc", ""), 3);
        assert!(get_comparable_distance("", "").is_nan());
    }

    #[test]
    fn test_onp_japanese_characters() {
        assert_eq!(edits("こんにちは", "こんばんは"), 4);
    }

    #[test]
    fn test_get_comparable_distance() {
        assert_eq!(get_comparable_distance("hello", "hello"), 1.0);
        assert_eq!(get_comparable_distance("abc", "abcd"), 0.75);
        assert!(get_comparable_distance("hello", "hallo") > 0.0);
        assert_eq!(get_comparable_distance("abc", "xyz"), -1.0);
    }

    #[test]
    fn scores_match_edit_distance_across_unicode_and_word_boundaries() {
        let words = ["A", "\u{c1}", "\u{4041}", "A\u{301}", "𠮟", "\u{10ffff}"];
        for len in [1, 63, 64, 65, 127, 128, 129] {
            for word in words {
                let a = word.repeat(len);
                let compare = scorer(&a);
                for b in ["", "Aあ", &a, &format!("𠮟{a}a")] {
                    let expected = 1.0 - edits(&a, b) as f32 / a.len().max(b.len()) as f32;
                    assert_eq!(compare(b, f32::NEG_INFINITY), expected);
                    assert!(compare(b, expected) <= expected);
                }
            }
        }
    }

    #[test]
    fn test_find_nearest() {
        let list = [
            ("apple".into(), "1".into()),
            ("banana".into(), "2".into()),
            ("apricot".into(), "3".into()),
        ];
        let (result, score) = find_nearest("aple", &list);
        assert_eq!(result, Some("1"));
        assert!(score > 0.5);
    }

    #[test]
    fn test_find_nearest_empty_list() {
        assert_eq!(find_nearest("test", &[]), (None, 0.0));
    }

    #[test]
    fn test_find_nearest_single_element() {
        let list = [("hello".into(), "1".into())];
        assert_eq!(find_nearest("hello", &list), (Some("1"), 1.0));
    }

    #[test]
    fn test_find_nearest_exact_match() {
        let list = [
            ("test".into(), "A".into()),
            ("testing".into(), "B".into()),
            ("best".into(), "C".into()),
            ("test".into(), "D".into()),
        ];
        assert_eq!(find_nearest("test", &list), (Some("A"), 1.0));
    }
}
