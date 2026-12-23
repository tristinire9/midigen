//! The Accompany page: point it at a track, and it writes others to go with it.
use crate::Settings;
use crate::accompany::{Accompanist, Band, Recipe, by_hand};
use crate::advice::Named;
use crate::brain::{Job, Shared};
use crate::edit::Edit;
use crate::fixpage::fixed_or_original;
use crate::mixpage::{BAR, choose, soft};
use crate::song::{Part, fresh};
use crate::window::{PINK, Page, SOFT, bold, menu_button, pick};
use crossbeam::channel::Sender;
use egui::{self, Align, ComboBox, FontId, Label, Layout, RichText, ScrollArea, TextEdit, Vec2};
use nice_plug::context::gui::GuiContext;
use std::sync::Arc;
use std::sync::atomic::Ordering;

const BUSY: [(u8, &str); 3] = [(0, "Sparse"), (1, "Medium"), (2, "Busy")];
const OCTAVES: [(i32, &str); 3] = [(-1, "−1"), (0, "Normal"), (1, "+1")];

pub struct AccompanyPage {
    settings: Arc<Settings>,
    shared: Arc<Shared>,
    jobs: Sender<Job>,
    pub host: Option<GuiContext>,
    /// The part whose details are open
    open: Option<u8>,
    /// Chords as they're being typed
    typed: Option<String>,
}

/// Something the user did to one part
enum Change {
    Recipe(u8, Recipe),
    Edit(u8),
    Remove(u8),
}

impl AccompanyPage {
    pub fn new(settings: Arc<Settings>, shared: Arc<Shared>, jobs: Sender<Job>) -> Self {
        Self { settings, shared, jobs, host: None, open: None, typed: None }
    }

    fn open_file(&self) {
        let chosen = rfd::AsyncFileDialog::new().add_filter("MIDI", &["mid", "midi"]).pick_file();
        let jobs = self.jobs.clone();
        std::thread::spawn(move || pollster::block_on(chosen).map(|f| jobs.send(Job::Open(f.path().into()))));
    }

    fn save_file(&self) {
        let chosen = rfd::AsyncFileDialog::new().add_filter("MIDI", &["mid"]).set_file_name("midigen-accompaniment.mid").save_file();
        let jobs = self.jobs.clone();
        std::thread::spawn(move || pollster::block_on(chosen).map(|f| jobs.send(Job::SaveWritten(f.path().into()))));
    }

    /// Draws the page. Returns the page to go to, if any.
    pub fn ui(&mut self, ui: &mut egui::Ui) -> Option<Page> {
        let mut go = None;
        self.shared.accompanying.store(true, Ordering::Relaxed); // the worker does the rest
        let (band, reading, says, listening, instruments) = {
            let v = self.shared.view.lock().unwrap();
            (v.band.clone(), v.reading.clone(), v.band_says.clone(), v.listening, v.instruments.clone())
        };
        // Work on a copy, so the lock isn't held while drawing
        let (mut template, chords, tracks, written) = {
            let s = self.settings.song.lock().unwrap();
            // A track that never said its name goes by its instrument
            let called = |p: &Part| {
                let kind = instruments.iter().find(|i| i.id == p.inst).map(|i| i.name.as_str());
                match kind.filter(|_| p.name.starts_with("Channel ")) {
                    Some(k) => format!("{k}, Ch {}", p.channel),
                    None => p.name.clone(),
                }
            };
            let (new, old): (Vec<_>, Vec<_>) = s.parts.iter().partition(|p| p.recipe.is_some());
            let tracks: Vec<(u8, String)> = old.iter().filter(|p| p.inst != "drums").map(|p| (p.channel, called(p))).collect();
            let written: Vec<(u8, Recipe, bool)> = new.iter().filter_map(|p| p.recipe.clone().map(|r| (p.channel, r, by_hand(p)))).collect();
            (s.template, s.chords.clone(), tracks, written)
        };

        ui.horizontal(|ui| {
            go = menu_button(ui).then_some(Page::Menu);
            ui.label(bold("Accompany", 20.0));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                let save = ui.add_enabled(!written.is_empty(), egui::Button::new(bold("Save MIDI", 15.0)));
                if save.on_hover_text("The new parts in one file, to drag in at the start of your song").clicked() {
                    self.save_file();
                }
            });
        });
        if tracks.is_empty() {
            ui.add_space(ui.available_height() * 0.2);
            ui.vertical_centered(|ui| {
                ui.label(bold(if listening { "Listening…" } else { "Bring in the track to go with" }, 26.0));
                ui.add_space(6.0);
                ui.label(RichText::new(if listening { "Stop when it’s been through the part you want." } else { "Set its output to Midigen and play it once, or open a MIDI file.\nThen choose what to add: a bass, strings, and so on." }).color(SOFT));
                ui.add_space(14.0);
                if ui.button("Open a MIDI file").clicked() {
                    self.open_file();
                }
            });
            return go;
        }
        ui.horizontal(|ui| {
            ui.label("Go with");
            let shown = tracks.iter().find(|t| t.0 == template).map_or(if template == 0 { "Everything" } else { "Pick a track" }, |t| t.1.as_str());
            let was = template;
            ComboBox::from_id_salt("template").width(210.0).truncate().selected_text(shown).show_ui(ui, |ui| {
                for (channel, name) in &tracks {
                    ui.selectable_value(&mut template, *channel, name.as_str());
                }
                if tracks.len() > 1 {
                    ui.selectable_value(&mut template, 0, "Everything");
                }
            });
            if template != was {
                let mut s = self.settings.song.lock().unwrap();
                // Chords put right for one track say nothing about another
                (s.template, s.chords, s.hand) = (template, String::new(), fresh());
                self.typed = None;
            }
            if let Some(host) = &self.host {
                ui.add_space(8.0);
                fixed_or_original(ui, host, &self.settings);
                soft(ui, "New parts follow the timing you pick.");
            }
        });
        ScrollArea::vertical().id_salt("accompany").auto_shrink(false).show(ui, |ui| {
            ui.set_max_width(ui.available_width() - BAR);
            if !says.is_empty() {
                ui.add(Label::new(RichText::new(&says).color(if says.starts_with("Saved") { SOFT } else { PINK })).wrap());
            }
            if let Some(r) = &reading {
                soft(ui, r.says.join(" "));
                ui.horizontal(|ui| {
                    ui.label(if r.first > 1 { format!("Chords, from bar {}", r.first) } else { "Chords".into() });
                    if !chords.is_empty() && ui.button("Use what it heard").clicked() {
                        self.put_right(String::new());
                        self.typed = None;
                    }
                    if r.wrong.is_empty() {
                        soft(ui, "Put any wrong ones right, and the parts follow.");
                    } else {
                        ui.add(Label::new(RichText::new(&r.wrong).color(PINK)).wrap());
                    }
                });
                let now = if chords.is_empty() { &r.text } else { &chords };
                let mut text = self.typed.clone().unwrap_or_else(|| now.clone());
                let box_ = TextEdit::multiline(&mut text).id(egui::Id::unique("heard chords")).desired_rows(2).desired_width(f32::INFINITY).margin(egui::Margin::symmetric(10, 6)).font(FontId::proportional(16.0));
                let shown = ui.add(box_);
                if shown.lost_focus() && text != *now {
                    self.put_right(text.clone());
                }
                self.typed = shown.has_focus().then_some(text);
                shown.on_hover_text("Bars split by |   C:3 lasts 3 beats   NC is silence");
            }
            ui.separator();
            let Some(band) = band else { return };
            let mut change = None;
            for (channel, recipe, hand) in &written {
                if let Some(c) = self.part(ui, &band, *channel, recipe, *hand) {
                    change = Some(c);
                }
            }
            ui.horizontal(|ui| {
                let names: Vec<Named> = band.instruments.iter().map(|i| Named { id: i.id.clone(), name: i.name.clone() }).collect();
                if let Some(inst) = choose(ui, "add", 185.0, "", &names) {
                    self.add(&band, &inst);
                }
                soft(ui, if written.is_empty() { "Add a part. Start with a bass or strings." } else { "Add another part" });
            });
            if !written.is_empty() {
                soft(ui, "To hear them, add an instrument track for each, set its input to Midigen on the channel shown, and turn on its monitor button. Record there to keep the part, or use Save MIDI.");
            }
            match change {
                Some(Change::Recipe(channel, mut r)) => {
                    r.heard = 0; // to be written afresh
                    let mut s = self.settings.song.lock().unwrap();
                    let swapped = s.parts.iter_mut().find(|p| p.channel == channel).is_some_and(|p| {
                        let other = p.inst != r.inst;
                        if other {
                            p.inst = r.inst.clone();
                            p.name = name_of(&band, &r.inst);
                        }
                        p.recipe = Some(r);
                        other
                    });
                    s.hand = fresh();
                    if swapped {
                        s.touch();
                    }
                }
                Some(Change::Edit(channel)) => {
                    self.shared.open_on.store(channel as u32, Ordering::Relaxed);
                    go = Some(Page::Edit);
                }
                Some(Change::Remove(channel)) => {
                    let mut s = self.settings.song.lock().unwrap();
                    s.parts.retain(|p| p.channel != channel);
                    s.touch();
                }
                None => {}
            }
        });
        go
    }

    fn put_right(&self, chords: String) {
        let mut s = self.settings.song.lock().unwrap();
        (s.chords, s.hand) = (chords, fresh());
    }

    fn add(&self, band: &Band, inst: &str) {
        let on = self.shared.made_on();
        let mut s = self.settings.song.lock().unwrap();
        let Some(channel) = s.free_channel(&on) else {
            drop(s);
            self.shared.view.lock().unwrap().band_says = "Every channel is in use, so there’s no room for another part.".into();
            return;
        };
        let part = Part { name: name_of(band, inst), inst: inst.into(), edit: Some(Edit { on: true, ..Default::default() }), recipe: Some(Recipe::new(inst)), ..Part::new(channel) };
        s.put(part, self.shared.bpm().unwrap_or(120.0));
    }

    /// Draws one part. Returns what the user did to it, if anything.
    fn part(&mut self, ui: &mut egui::Ui, band: &Band, channel: u8, was: &Recipe, hand: bool) -> Option<Change> {
        let kind = band.instruments.iter().find(|i| i.id == was.inst)?;
        let mut r = was.clone();
        let mut change = None;
        let open = self.open == Some(channel);
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 7.0;
            let names: Vec<Named> = band.instruments.iter().map(|i| Named { id: i.id.clone(), name: i.name.clone() }).collect();
            if let Some(inst) = choose(ui, ("inst", channel), 140.0, &r.inst, &names) {
                let lines = |k: Option<&Accompanist>| k.is_some_and(|k| k.lines.iter().any(|l| l.id == r.line));
                if !lines(band.instruments.iter().find(|i| i.id == inst)) {
                    r.line = "auto".into();
                }
                r.inst = inst;
            }
            for (id, now, list, wide) in [("mood", &mut r.mood, &band.moods, 124.0), ("style", &mut r.style, &band.styles, 140.0), ("line", &mut r.line, &kind.lines, 170.0)] {
                if let Some(x) = choose(ui, (id, channel), wide, now, list) {
                    *now = x;
                }
            }
            ui.label(format!("Ch {channel}"));
            if ui.button(if open { "Less" } else { "More" }).clicked() {
                self.open = if open { None } else { Some(channel) };
            }
        });
        if open {
            ui.horizontal(|ui| {
                pick(ui, ("density", channel), 84.0, &mut r.density, &BUSY);
                ui.label("Octave");
                pick(ui, ("octave", channel), 84.0, &mut r.octave, &OCTAVES);
                if ui.button("New take").on_hover_text("Writes it again, a little differently").clicked() {
                    r.seed = r.seed.wrapping_add(1) % 1_000_000;
                }
                if ui.button("Edit by hand").clicked() {
                    change = Some(Change::Edit(channel));
                }
                if ui.button("Remove").clicked() {
                    change = Some(Change::Remove(channel));
                }
            });
        }
        soft(ui, if hand { "You’ve changed this one by hand. Changing its settings here writes it afresh.".into() } else if was.heard == 0 { "Writing…".into() } else { was.says.join(" ") });
        ui.allocate_space(Vec2::new(1.0, 2.0));
        if r != *was {
            change = Some(Change::Recipe(channel, r));
        }
        change
    }
}

fn name_of(band: &Band, inst: &str) -> String {
    band.instruments.iter().find(|i| i.id == inst).map_or(inst.into(), |i| i.name.clone())
}
