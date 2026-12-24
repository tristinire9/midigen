//! The window: a menu, and a page for each thing Midigen does. Mix and Master are only on the
//! menu inside Studio One.
use crate::accompanypage::AccompanyPage;
use crate::createpage::CreatePage;
use crate::desk;
use crate::editpage::EditPage;
use crate::fixpage::FixPage;
use crate::mixpage::MixPages;
use egui::{self, Align, Color32, ComboBox, CornerRadius, CursorIcon, FontData, FontDefinitions, FontFamily, FontId, Label, Layout, Margin, RichText, Sense, Stroke, StrokeKind, TextStyle, UiBuilder, Vec2, ViewportCommand};
use nice_plug::context::gui::GuiContext;
use nice_plug::editor::ResizeHint;
use nice_plug::editor::dpi::LogicalSize;
use nice_plug_egui::baseview::HandlerError;
use nice_plug_egui::{EguiNiceSettings, Frame, NiceEguiApp, RepaintNotifier};
use std::cell::Cell;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The size it first opens at. The pages are laid out for this width, so it can't be narrower.
pub const SIZE: (f32, f32) = (760.0, 540.0);
const LEAST: (f32, f32) = (SIZE.0, 440.0);
const MOST: (f32, f32) = (2600.0, 1700.0);

/// Lets the window be dragged to size
fn resizing() -> ResizeHint {
    ResizeHint::resizable().with_min_max_logical_size(Some(LogicalSize::new(LEAST.0, LEAST.1)), Some(LogicalSize::new(MOST.0, MOST.1)))
}

fn sensible((w, h): (f32, f32)) -> (f32, f32) {
    // Something unreadable in a saved song, rather than a size, becomes the usual one
    if w.is_finite() && h.is_finite() { (w.clamp(LEAST.0, MOST.0), h.clamp(LEAST.1, MOST.1)) } else { SIZE }
}

/// How the window is set up. It's drawn again every 100 ms, by asking `again` each time it's drawn.
/// egui's own way to ask for that ignores the wait on Windows, and draws without a pause on the
/// host's own thread, which leaves the host too busy to answer the mouse or close the window.
pub fn settings(title: &str) -> EguiNiceSettings {
    EguiNiceSettings { title: title.into(), resize_hint: resizing(), repaint_poll_interval: Duration::from_millis(100), ..Default::default() }
}

thread_local! {
    static SPARE: Cell<f32> = const { Cell::new(0.0) };
}
/// How much taller the window is than it first opens, for pages with a picture that can grow
pub fn spare() -> f32 {
    SPARE.get()
}

pub const INK: Color32 = Color32::from_rgb(0xf5, 0xf0, 0xf0);
pub const SOFT: Color32 = Color32::from_rgb(0xb3, 0xa8, 0xac);
pub const BACK: Color32 = Color32::from_rgb(0x17, 0x14, 0x16);
pub const FIELD: Color32 = Color32::from_rgb(0x2e, 0x27, 0x2a);
pub const LINE: Color32 = Color32::from_rgb(0x44, 0x3b, 0x3f);
pub const RED: Color32 = Color32::from_rgb(0xc5, 0x17, 0x33);
/// For things that want attention. Lighter than RED, so it reads as text.
pub const PINK: Color32 = Color32::from_rgb(0xff, 0x7d, 0x8e);
pub const GREEN: Color32 = Color32::from_rgb(0x7f, 0xd6, 0x9b);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Page {
    Menu,
    Create,
    Accompany,
    Edit,
    Fix,
    Mix,
    Master,
}

/// The pages a window offers. Midigen itself works with MIDI; Midigen Mix only hears sound.
pub fn pages(midi: bool, studio_one: bool) -> Vec<Page> {
    let mut list = vec![];
    if midi {
        list.extend([Page::Create, Page::Accompany, Page::Edit, Page::Fix]);
    }
    if studio_one {
        list.extend([Page::Mix, Page::Master]);
    }
    list
}

pub struct Window {
    midi: Option<(CreatePage, AccompanyPage, EditPage, FixPage)>,
    mix: MixPages,
    page: Page,
    /// Asks for the window to be drawn again
    again: RepaintNotifier,
    /// The size to open at, kept with the song
    size: Arc<Mutex<(f32, f32)>>,
    /// Frames drawn since it was opened, and the size it's being opened at
    drawn: u32,
    target: Vec2,
    /// From the mouse to the window's far corner, while the corner is dragged
    grab: Option<Vec2>,
}

impl Window {
    pub fn new(midi: Option<(CreatePage, AccompanyPage, EditPage, FixPage)>, again: RepaintNotifier, size: Arc<Mutex<(f32, f32)>>) -> Self {
        Self { midi, mix: MixPages::default(), page: Page::Menu, again, size, drawn: 0, target: Vec2::new(SIZE.0, SIZE.1), grab: None }
    }

    /// Settles the window's size with the host. On a scaled display the window is bigger than the
    /// host was first told, and the framework's word about it is lost because the window doesn't
    /// count as open yet. The host then cuts off the edges. So it's told again, now that it listens:
    /// a size that hasn't changed isn't passed on, which is why it takes two steps.
    fn fit(&mut self, ui: &egui::Ui, now: Vec2) {
        self.drawn = self.drawn.saturating_add(1);
        match self.drawn {
            2 => ui.ctx().send_viewport_cmd(ViewportCommand::InnerSize(self.target + Vec2::new(2.0, 2.0))),
            5 => ui.ctx().send_viewport_cmd(ViewportCommand::InnerSize(self.target)),
            0..9 => {}
            _ => *self.size.lock().unwrap() = sensible((now.x, now.y)),
        }
        SPARE.set((now.y - SIZE.1).max(0.0));
    }

    /// The corner to drag, for hosts whose own edges can't be
    fn corner(&mut self, ui: &mut egui::Ui, whole: egui::Rect) {
        let area = egui::Rect::from_min_max(whole.max - Vec2::splat(18.0), whole.max);
        let r = ui.interact(area, ui.scope_id().with("corner"), Sense::drag());
        if r.hovered() || r.dragged() {
            ui.ctx().set_cursor_icon(CursorIcon::ResizeNwSe);
        }
        let line = Stroke::new(1.5, if r.hovered() || r.dragged() { INK } else { SOFT });
        for k in [5.0, 10.0] {
            ui.painter().line_segment([whole.max - Vec2::new(k + 3.0, 3.0), whole.max - Vec2::new(3.0, k + 3.0)], line);
        }
        match r.interact_pointer_pos().filter(|_| r.dragged()) {
            Some(at) => {
                let grab = *self.grab.get_or_insert(whole.max - at);
                let (w, h) = sensible((at.x + grab.x - whole.min.x, at.y + grab.y - whole.min.y));
                if (Vec2::new(w, h) - whole.size()).length() > 1.0 {
                    ui.ctx().send_viewport_cmd(ViewportCommand::InnerSize(Vec2::new(w, h)));
                }
            }
            None => self.grab = None,
        }
    }
}

pub(crate) fn style(ctx: &egui::Context) {
    let mut fonts = FontDefinitions::default();
    for (name, bytes) in [("regular", include_bytes!("regular.ttf").as_slice()), ("bold", include_bytes!("bold.ttf"))] {
        fonts.font_data.insert(name.into(), Arc::new(FontData::from_static(bytes)));
        fonts.families.insert(FontFamily::Name(name.into()), vec![name.into()]);
    }
    fonts.families.insert(FontFamily::Proportional, vec!["regular".into()]);
    fonts.families.insert(FontFamily::Monospace, vec!["regular".into()]);
    ctx.set_fonts(fonts);
    ctx.set_theme(egui::Theme::Dark);
    ctx.all_styles_mut(|s| {
        for t in [TextStyle::Body, TextStyle::Button, TextStyle::Monospace] {
            s.text_styles.insert(t, FontId::proportional(15.0));
        }
        s.text_styles.insert(TextStyle::Small, FontId::proportional(13.0));
        s.spacing.item_spacing = Vec2::new(10.0, 8.0);
        s.spacing.button_padding = Vec2::new(12.0, 6.0);
        s.spacing.interact_size.y = 32.0;
        s.spacing.icon_width = 18.0;
        s.interaction.selectable_labels = false;
        let v = &mut s.visuals;
        v.panel_fill = BACK;
        v.window_fill = FIELD;
        v.window_stroke = Stroke::new(1.0, LINE);
        v.extreme_bg_color = FIELD;
        v.selection.bg_fill = RED;
        v.selection.stroke = Stroke::new(1.0, INK);
        v.slider_trailing_fill = true;
        // A blinking cursor asks to be drawn later in the way `settings` describes, so on Windows it
        // would draw without a pause for as long as a text box is in use
        v.text_cursor.blink = false;
        let (rest, over) = (Stroke::new(1.0, INK), Color32::from_rgb(0x3f, 0x35, 0x39));
        for (w, fill, line) in [(&mut v.widgets.inactive, FIELD, LINE), (&mut v.widgets.hovered, over, SOFT), (&mut v.widgets.active, over, INK), (&mut v.widgets.open, over, SOFT), (&mut v.widgets.noninteractive, BACK, LINE)] {
            (w.bg_fill, w.weak_bg_fill, w.fg_stroke, w.bg_stroke, w.corner_radius, w.expansion) = (fill, fill, rest, Stroke::new(1.0, line), CornerRadius::same(6), 0.0);
        }
    });
}

pub fn bold(text: impl Into<String>, size: f32) -> RichText {
    RichText::new(text).font(FontId::new(size, FontFamily::Name("bold".into())))
}

pub fn pick<T: PartialEq + Copy>(ui: &mut egui::Ui, id: impl std::hash::Hash + std::fmt::Debug, width: f32, now: &mut T, list: &[(T, &str)]) {
    let shown = list.iter().find(|x| x.0 == *now).map_or("Other", |x| x.1);
    ComboBox::from_id_salt(id).width(width).selected_text(shown).show_ui(ui, |ui| {
        for (v, name) in list {
            ui.selectable_value(now, *v, *name);
        }
    });
}

pub fn menu_button(ui: &mut egui::Ui) -> bool {
    ui.button("Menu").clicked()
}

/// One choice on the menu
fn card(ui: &mut egui::Ui, size: Vec2, name: &str, about: &str) -> bool {
    let (area, r) = ui.allocate_exact_size(size, Sense::click());
    let (fill, line) = if r.hovered() || r.has_focus() { (Color32::from_rgb(0x3f, 0x35, 0x39), INK) } else { (FIELD, LINE) };
    ui.painter().rect_filled(area, 10.0, fill);
    ui.painter().rect_stroke(area, 10.0, Stroke::new(1.0, line), StrokeKind::Inside);
    let mut inside = ui.new_child(UiBuilder::new().max_rect(area.shrink(18.0)).layout(Layout::top_down(Align::Min)));
    inside.label(bold(name, 22.0));
    inside.add(Label::new(RichText::new(about).color(SOFT)).wrap());
    r.clicked()
}

fn menu(ui: &mut egui::Ui, list: &[Page]) -> Option<Page> {
    let mut chosen = None;
    ui.label(bold("Midigen", 24.0));
    if list.is_empty() {
        ui.add_space(150.0);
        ui.vertical_centered(|ui| {
            ui.label(bold("Midigen Mix works in Studio One", 26.0));
            ui.add_space(6.0);
            ui.label(RichText::new("It needs to know which tracks you’ve selected, and only Studio One\n(now Fender Studio Pro) says so. Your sound passes through unchanged.").color(SOFT));
        });
        return None;
    }
    ui.add_space(if list.len() > 3 { 28.0 } else { 70.0 });
    ui.vertical_centered(|ui| ui.label(bold("What would you like to do?", 26.0)));
    ui.add_space(20.0);
    let gap = 14.0;
    let across = if list.len() > 4 { 3 } else { 2 };
    let wide = if across == 3 { 230.0 } else { 300.0 };
    ui.spacing_mut().item_spacing = Vec2::splat(gap);
    for row in list.chunks(across) {
        ui.horizontal(|ui| {
            ui.add_space((ui.available_width() - wide * row.len() as f32 - gap * (row.len() - 1) as f32) / 2.0);
            for page in row {
                let (name, about) = match page {
                Page::Create => ("Create", "Chords into parts that sound played, with pedal and swells."),
                Page::Accompany => ("Accompany", "A bass, strings or more, written to go with a vocal or track you have."),
                Page::Edit => ("Edit", "Change notes, and draw how they swell, bend and ring."),
                Page::Fix => ("Fix MIDI", "Tidy the timing, pedal and fades of your MIDI together."),
                Page::Mix => ("Mix", "Pointers for the tracks you’ve selected: level, EQ, compression and stereo."),
                _ => ("Master", "The steps of a master, checked against your song and ticked off as you go."),
            };
            if card(ui, Vec2::new(wide, 130.0), name, about) {
                chosen = Some(*page);
            }
            }
        });
    }
    chosen
}

impl NiceEguiApp for Window {
    fn build(&mut self, ctx: egui::Context, host: GuiContext, _: &mut Frame) -> Result<(), HandlerError> {
        style(&ctx);
        let (w, h) = sensible(*self.size.lock().unwrap());
        (self.drawn, self.target, self.grab) = (0, Vec2::new(w, h), None);
        if let Some((_, accompany, _, fix)) = &mut self.midi {
            accompany.host = Some(host.clone());
            fix.host = Some(host);
        }
        Ok(())
    }

    fn editor_closed(&mut self) {
        if let Some((_, accompany, _, fix)) = &mut self.midi {
            accompany.host = None;
            fix.host = None;
        }
        self.mix.rest();
    }

    fn ui(&mut self, ui: &mut egui::Ui, _: &mut Frame) {
        self.again.request_repaint();
        let whole = ui.max_rect();
        self.fit(ui, whole.size());
        self.page(ui);
        self.corner(ui, whole);
    }
}

impl Window {
    fn page(&mut self, ui: &mut egui::Ui) {
        let list = pages(self.midi.is_some(), desk::here());
        // With one thing to do, there's nothing to choose
        if let [only] = list[..] {
            self.page = only;
        }
        let many = list.len() > 1;
        if self.page == Page::Fix && let Some((.., fix)) = &mut self.midi {
            if fix.ui(ui, many) {
                self.page = Page::Menu;
            }
            return;
        }
        egui::Frame::new().fill(BACK).inner_margin(Margin::symmetric(20, 14)).show(ui, |ui| {
            ui.set_min_size(ui.available_size());
            match self.page {
                Page::Create => {
                    if let Some(to) = self.midi.as_mut().map_or(Some(Page::Menu), |m| m.0.ui(ui)) {
                        self.page = to;
                    }
                }
                Page::Accompany => {
                    if let Some(to) = self.midi.as_mut().map_or(Some(Page::Menu), |m| m.1.ui(ui)) {
                        self.page = to;
                    }
                }
                Page::Edit => {
                    if let Some(to) = self.midi.as_mut().map_or(Some(Page::Menu), |m| m.2.ui(ui)) {
                        self.page = to;
                    }
                }
                Page::Mix | Page::Master => {
                    if self.mix.ui(ui, self.page == Page::Master) {
                        self.mix.rest();
                        self.page = Page::Menu;
                    }
                }
                _ => {
                    if let Some(page) = menu(ui, &list) {
                        self.page = page;
                    }
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_size_is_kept_within_reason() {
        assert_eq!(sensible((1000.0, 700.0)), (1000.0, 700.0));
        assert_eq!(sensible((10.0, 90000.0)), (LEAST.0, MOST.1));
        assert_eq!(sensible((f32::NAN, 500.0)), SIZE);
    }

    #[test]
    fn mix_and_master_only_show_in_studio_one() {
        assert_eq!(pages(true, true), [Page::Create, Page::Accompany, Page::Edit, Page::Fix, Page::Mix, Page::Master]);
        assert_eq!(pages(true, false), [Page::Create, Page::Accompany, Page::Edit, Page::Fix]);
        assert_eq!(pages(false, true), [Page::Mix, Page::Master]);
        assert!(pages(false, false).is_empty());
    }
}
