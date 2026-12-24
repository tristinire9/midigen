//! The chords on the Accompany page, laid out along the track they were heard in. The track stays
//! where it is, so taking a chord out or changing its length gives its time to a neighbour, and
//! nothing after it moves.
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// The shortest a chord can be made, in ticks
pub const LEAST: i32 = 120;

fn yes() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Laid {
    /// Its name, or NC for silence
    pub n: String,
    /// In ticks
    pub from: i32,
    pub to: i32,
    /// The style it's played in, or empty for each part's own
    #[serde(default)]
    pub style: String,
    /// False if the name can't be read, and so it's silent
    #[serde(default = "yes", skip_serializing)]
    pub ok: bool,
    /// Whether it clashes with what's sung over it
    #[serde(default, skip_serializing)]
    pub rubs: bool,
}

impl Laid {
    pub fn rest(&self) -> bool {
        self.n == "NC"
    }
}

/// Takes the picked chords out. The one before each carries on instead, or the one after it where
/// there's only silence before. The last one left stays. Returns a chord to pick next.
pub fn remove(list: &mut Vec<Laid>, picked: &BTreeSet<usize>) -> usize {
    let Some(end) = list.last().map(|c| c.to).filter(|_| (0..list.len()).any(|i| !picked.contains(&i))) else { return 0 };
    let mut out: Vec<Laid> = vec![];
    // Where time that nothing has taken over yet starts, and whether something was just taken out
    let (mut spare, mut parted) = (None, false);
    for (i, mut c) in list.drain(..).enumerate() {
        if picked.contains(&i) {
            parted = true;
            match out.last_mut().filter(|p| spare.is_none() && (!p.rest() || c.rest())) {
                Some(p) => p.to = c.to,
                None => spare = spare.or(Some(c.from)),
            }
            continue;
        }
        c.from = spare.take().unwrap_or(c.from);
        // Two of the same with nothing between them any more are one
        match out.last_mut().filter(|p| parted && p.n == c.n && p.style == c.style) {
            Some(p) => p.to = c.to,
            None => out.push(c),
        }
        parted = false;
    }
    if let Some(p) = out.last_mut() {
        p.to = end;
    }
    *list = out;
    let before = picked.first().map_or(0, |i| i.saturating_sub(1)).min(list.len() - 1);
    if list[before].rest() && before + 1 < list.len() { before + 1 } else { before }
}

/// Makes one chord of all from the first picked to the last, called what the first of them is
pub fn join(list: &mut Vec<Laid>, picked: &BTreeSet<usize>) {
    let (Some(&a), Some(&z)) = (picked.first(), picked.last()) else { return };
    if z >= list.len() || a == z {
        return;
    }
    let mut one = list[a..=z].iter().find(|c| !c.rest()).unwrap_or(&list[a]).clone();
    (one.from, one.to) = (list[a].from, list[z].to);
    list.splice(a..=z, [one]);
}

/// Cuts a chord in two, near its middle. Returns whether there was room.
pub fn split(list: &mut Vec<Laid>, i: usize, snap: impl Fn(i32) -> i32) -> bool {
    let Some(c) = list.get_mut(i).filter(|c| c.to - c.from >= LEAST * 2) else { return false };
    let middle = (c.from + c.to) / 2;
    let at = Some(snap(middle)).filter(|t| *t >= c.from + LEAST && *t <= c.to - LEAST).unwrap_or(middle);
    let second = Laid { from: at, ..c.clone() };
    c.to = at;
    list.insert(i + 1, second);
    true
}

/// Where the edge before a chord can go, when it's asked to go to `at`
pub fn edge(list: &[Laid], i: usize, at: i32) -> i32 {
    let (lo, hi) = (list[i - 1].from + LEAST, list[i].to - LEAST);
    if lo > hi { list[i].from } else { at.clamp(lo, hi) }
}

/// Moves the edge between a chord and the one before it
pub fn move_edge(list: &mut [Laid], i: usize, at: i32) {
    if i > 0 && i < list.len() {
        let at = edge(list, i, at);
        (list[i - 1].to, list[i].from) = (at, at);
    }
}

/// The nearest place for an edge: where something was struck, or a step of the beat if nothing's given
pub fn snap(at: i32, strikes: &[i32], step: i32) -> i32 {
    let i = strikes.partition_point(|s| *s < at);
    let near = strikes[i.saturating_sub(1)..(i + 1).min(strikes.len())].iter().copied().min_by_key(|s| (s - at).abs());
    near.unwrap_or_else(|| (at as f64 / step.max(1) as f64).round() as i32 * step.max(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lay(text: &str) -> Vec<Laid> {
        text.split_whitespace().enumerate().map(|(i, n)| Laid { n: n.into(), from: i as i32 * 960, to: (i as i32 + 1) * 960, style: String::new(), ok: true, rubs: false }).collect()
    }
    fn told(list: &[Laid]) -> String {
        assert!(list.windows(2).all(|w| w[0].to == w[1].from) && list.iter().all(|c| c.to > c.from), "no gaps: {list:?}");
        list.iter().map(|c| format!("{}:{}", c.n, (c.to - c.from) as f32 / 960.0)).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn a_chord_taken_out_leaves_the_others_where_they_are() {
        for (was, picked, want, next) in [
            ("C Am F G", vec![1], "C:2 F:1 G:1", 0),
            ("C Am F G", vec![1, 2], "C:3 G:1", 0),
            ("C Am F G", vec![0], "Am:2 F:1 G:1", 0),
            ("C Am F G", vec![0, 1, 3], "F:4", 0),
            ("NC C Am F", vec![1], "NC:1 Am:2 F:1", 1),
            ("NC C Am", vec![0], "C:2 Am:1", 0),
            ("NC C Am", vec![1, 2], "NC:3", 0),
            ("C NC Am", vec![1], "C:2 Am:1", 0),
            ("G C G F", vec![1], "G:3 F:1", 0),
            ("G G F", vec![2], "G:1 G:2", 1),
            ("C Am", vec![0, 1], "C:1 Am:1", 0),
        ] {
            let mut list = lay(was);
            let at = remove(&mut list, &picked.iter().copied().collect());
            assert_eq!((told(&list).as_str(), at), (want, next), "{was} without {picked:?}");
        }
    }

    #[test]
    fn chords_are_split_joined_and_stretched() {
        let mut list = lay("C Am F G");
        join(&mut list, &[1, 3].into());
        assert_eq!(told(&list), "C:1 Am:3");
        assert!(split(&mut list, 1, |t| snap(t, &[], 960)));
        assert_eq!(told(&list), "C:1 Am:2 Am:1");
        move_edge(&mut list, 1, 480);
        assert_eq!(told(&list), "C:0.5 Am:2.5 Am:1");
        move_edge(&mut list, 1, -5000);
        assert_eq!(list[0].to, LEAST, "never to nothing");
        move_edge(&mut list, 0, 500);
        move_edge(&mut list, 9, 500);
        assert!(!split(&mut list, 0, |t| t));
        let mut list = lay("NC C");
        join(&mut list, &[0, 1].into());
        assert_eq!(told(&list), "C:2");
    }

    #[test]
    fn edges_go_to_what_was_struck_or_to_the_beat() {
        assert_eq!([90, 100, 160, 400].map(|t| snap(t, &[100, 200], 480)), [100, 100, 200, 200]);
        assert_eq!([200, 300].map(|t| snap(t, &[], 480)), [0, 480]);
    }
}
