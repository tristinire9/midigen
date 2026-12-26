//! A picture of a song that's wider than the window: scrolled along, zoomed, and kept up with the
//! song as it plays. Create and Accompany both use it.
use crate::window::bold;
use egui::scroll_area::{DragScroll, ScrollSource};
use egui::{Rect, ScrollArea, Sense, Ui, Vec2};

/// Points to a beat: at most, and to begin with
const CLOSEST: f32 = 200.0;
const USUAL: f32 = 44.0;
/// Room under a picture for its scroll bar
pub const UNDER: f32 = 12.0;

pub struct View {
    /// Points to a beat, as asked for, and as shown. A short song is stretched to fill the width.
    zoom: f32,
    pub shown: f32,
    /// How far along it is, in points
    pub along: f32,
    /// How wide it was last, and the points to a beat that fit the whole song in that
    wide: f32,
    whole: f32,
    head: Option<f32>,
    /// Somewhere to go, in ticks
    want: Option<(i32, i32)>,
}

impl Default for View {
    fn default() -> Self {
        Self { zoom: USUAL, shown: USUAL, along: 0.0, wide: 0.0, whole: 0.0, head: None, want: None }
    }
}

impl View {
    /// Goes closer or further, keeping the middle where it is
    fn zoom_by(&mut self, by: f32) {
        self.zoom = (self.shown * by).clamp(self.whole, CLOSEST.max(self.whole));
        self.along = (self.along + self.wide / 2.0) * self.zoom / self.shown - self.wide / 2.0;
        self.shown = self.zoom;
    }

    /// The buttons to go closer and further, for a row laid out from the right
    pub fn buttons(&mut self, ui: &mut Ui) {
        for (name, by, hint) in [("+", 1.5, "Closer"), ("−", 1.0 / 1.5, "Further away")] {
            if ui.add(egui::Button::new(bold(name, 15.0)).min_size(Vec2::new(34.0, 32.0))).on_hover_text(hint).clicked() {
                self.zoom_by(by);
            }
        }
    }

    /// Scrolls to show what's between two ticks, next time it's drawn
    pub fn reveal(&mut self, from: i32, to: i32) {
        self.want = Some((from, to));
    }

    /// Draws a song of `end` ticks, with `head` where it's playing. `draw` gets the whole picture's
    /// place, which reaches past both sides of what's on screen, and points to a tick.
    pub fn show(&mut self, ui: &mut Ui, tall: f32, end: i32, head: Option<f32>, draw: impl FnOnce(&mut Ui, Rect, f32)) {
        self.wide = ui.available_width();
        self.whole = self.wide / (end.max(1) as f32 / 960.0);
        let over = Rect::from_min_size(ui.cursor().min, Vec2::new(self.wide, tall));
        let pinch = ui.input(|i| if i.pointer.hover_pos().is_some_and(|p| over.contains(p)) { i.zoom_delta() } else { 1.0 });
        if pinch != 1.0 {
            self.zoom_by(pinch);
        }
        self.shown = self.zoom.max(self.whole);
        let scale = self.shown / 960.0;
        // Keeps up with the song as it plays
        let moved = std::mem::replace(&mut self.head, head) != head;
        if let Some(at) = head.filter(|h| moved && *h < end as f32).map(|h| h * scale)
            && !(self.along..self.along + self.wide * 0.85).contains(&at)
        {
            self.along = at - 30.0;
        }
        if let Some((from, to)) = self.want.take() {
            let (from, to) = (from as f32 * scale, to as f32 * scale);
            // If there isn't room for all of it, its start
            self.along = self.along.max(to - self.wide).min(from);
        }
        let long = (end as f32 * scale).max(self.wide);
        self.along = self.along.clamp(0.0, long - self.wide);
        let shown = ui.scope(|ui| {
            // An ordinary mouse wheel goes along too
            ui.style_mut().always_scroll_the_only_direction = true;
            // Springing back from the end goes by how long it was last time, so when a song grows it
            // would pull away from what was just added
            ui.spacing_mut().scroll.kinetic.rubber_band = false;
            let from = ScrollSource { drag: DragScroll::Never, ..ScrollSource::ALL };
            ScrollArea::horizontal().id_salt("stage").max_height(tall).auto_shrink(false).scroll_source(from).horizontal_scroll_offset(self.along).show(ui, |ui| {
                let (area, _) = ui.allocate_exact_size(Vec2::new(long, tall - UNDER), Sense::hover());
                draw(ui, area, scale);
            })
        });
        self.along = shown.inner.state.clamped_offset().x;
    }
}
