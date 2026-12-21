//! The plug-in's window: the parts it has heard, what each one is, and how much to fix.
use crate::Settings;
use crate::brain::{Instrument, Job, Shared};
use crate::song::Part;
use crossbeam::channel::Sender;
use nice_plug::context::gui::GuiContext;
use nice_plug_egui::baseview::HandlerError;
use egui::{self, Align, Color32, ComboBox, CornerRadius, FontData, FontDefinitions, FontFamily, FontId, Layout, Margin, RichText, ScrollArea, Sense, Stroke, TextStyle, Vec2};
use nice_plug_egui::{Frame, NiceEguiApp};
use std::sync::Arc;
use std::time::Duration;

pub const SIZE: (f32, f32) = (760.0, 540.0);

const INK: Color32 = Color32::from_rgb(0xf5, 0xf0, 0xf0);
const SOFT: Color32 = Color32::from_rgb(0xb3, 0xa8, 0xac);
const BACK: Color32 = Color32::from_rgb(0x17, 0x14, 0x16);
const FIELD: Color32 = Color32::from_rgb(0x2e, 0x27, 0x2a);
const LINE: Color32 = Color32::from_rgb(0x44, 0x3b, 0x3f);
const RED: Color32 = Color32::from_rgb(0xc5, 0x17, 0x33);

const GRIDS: [(&str, &str); 6] = [("auto", "Work it out"), ("8", "Eighths"), ("16", "Sixteenths"), ("3", "Triplets"), ("6", "Sixteenth triplets"), ("32", "32nds")];
const FADES: [(u8, &str); 4] = [(11, "11 Expression"), (1, "1 Mod wheel"), (2, "2 Breath"), (7, "7 Volume")];
const STRENGTH: [(f32, &str); 4] = [(0.0, "Off"), (0.5, "Light"), (1.0, "Natural"), (1.5, "Strong")];

pub struct Window {
    settings: Arc<Settings>,
    shared: Arc<Shared>,
    jobs: Sender<Job>,
    host: Option<GuiContext>,
    /// The channel whose details are open
    open: Option<u8>,
    tuning: bool,
    clearing: bool,
}

impl Window {
    pub fn new(settings: Arc<Settings>, shared: Arc<Shared>, jobs: Sender<Job>) -> Self {
        Self { settings, shared, jobs, host: None, open: None, tuning: false, clearing: false }
    }

    fn ask_file(&self, save: bool) {
        // Made here because Mac wants its windows started from this thread; waited for on another
        let dialog = rfd::AsyncFileDialog::new().add_filter("MIDI", &["mid", "midi"]);
        let jobs = self.jobs.clone();
        if save {
            let chosen = dialog.set_file_name("midigen-fixed.mid").save_file();
            std::thread::spawn(move || pollster::block_on(chosen).map(|f| jobs.send(Job::Save(f.path().into()))));
        } else {
            let chosen = dialog.pick_file();
            std::thread::spawn(move || pollster::block_on(chosen).map(|f| jobs.send(Job::Open(f.path().into()))));
        }
    }
}

fn style(ctx: &egui::Context) {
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
        let (rest, over) = (Stroke::new(1.0, INK), Color32::from_rgb(0x3f, 0x35, 0x39));
        for (w, fill, line) in [(&mut v.widgets.inactive, FIELD, LINE), (&mut v.widgets.hovered, over, SOFT), (&mut v.widgets.active, over, INK), (&mut v.widgets.open, over, SOFT), (&mut v.widgets.noninteractive, BACK, LINE)] {
            (w.bg_fill, w.weak_bg_fill, w.fg_stroke, w.bg_stroke, w.corner_radius, w.expansion) = (fill, fill, rest, Stroke::new(1.0, line), CornerRadius::same(6), 0.0);
        }
    });
}

fn bold(text: impl Into<String>, size: f32) -> RichText {
    RichText::new(text).font(FontId::new(size, FontFamily::Name("bold".into())))
}

fn pick<T: PartialEq + Copy>(ui: &mut egui::Ui, id: impl std::hash::Hash + std::fmt::Debug, width: f32, now: &mut T, list: &[(T, &str)]) {
    let shown = list.iter().find(|x| x.0 == *now).map_or("Other", |x| x.1);
    ComboBox::from_id_salt(id).width(width).selected_text(shown).show_ui(ui, |ui| {
        for (v, name) in list {
            ui.selectable_value(now, *v, *name);
        }
    });
}

impl NiceEguiApp for Window {
    fn build(&mut self, ctx: egui::Context, host: GuiContext, _: &mut Frame) -> Result<(), HandlerError> {
        style(&ctx);
        self.host = Some(host);
        Ok(())
    }

    fn editor_closed(&mut self) {
        self.host = None;
    }

    fn ui(&mut self, ui: &mut egui::Ui, _: &mut Frame) {
        ui.ctx().request_repaint_after(Duration::from_millis(100));
        let (instruments, says, message, listening) = {
            let v = self.shared.view.lock().unwrap();
            (v.instruments.clone(), v.says.clone(), v.message.clone(), v.listening)
        };
        // Work on a copy, so the lock isn't held while drawing
        let mut song = self.settings.song.lock().unwrap().clone();
        let was = (song.parts.clone(), song.grid.clone(), song.pedal_in, song.pedal_out, song.fade_cc);
        let empty = song.parts.is_empty();

        egui::Frame::new().fill(BACK).inner_margin(Margin::symmetric(20, 14)).show(ui, |ui| {
            ui.set_min_size(ui.available_size());
            ui.horizontal(|ui| {
                ui.label(bold("Midigen", 24.0));
                ui.add_space(10.0);
                let host = self.host.clone();
                if let Some(host) = &host {
                    let set = host.param_setter();
                    let now = self.settings.repaired.value();
                    ui.spacing_mut().item_spacing.x = 2.0;
                    for (on, name) in [(true, "Fixed"), (false, "Original")] {
                        let b = egui::Button::new(bold(name, 15.0)).fill(if now == on { RED } else { FIELD }).min_size(Vec2::new(86.0, 34.0));
                        if ui.add(b).clicked() && now != on {
                            set.begin_set_parameter(&self.settings.repaired);
                            set.set_parameter(&self.settings.repaired, on);
                            set.end_set_parameter(&self.settings.repaired);
                        }
                    }
                    ui.spacing_mut().item_spacing.x = 10.0;
                    ui.add_space(12.0);
                    ui.label("Timing fix");
                    let mut amount = self.settings.amount.value();
                    ui.spacing_mut().slider_width = 130.0;
                    let r = ui.add(egui::Slider::new(&mut amount, 0..=100).step_by(5.0).suffix("%"));
                    if r.drag_started() || (r.changed() && !r.dragged()) {
                        set.begin_set_parameter(&self.settings.amount);
                    }
                    if r.changed() {
                        set.set_parameter(&self.settings.amount, amount);
                        self.shared.amount.store(amount as u32, std::sync::atomic::Ordering::Relaxed);
                    }
                    if r.drag_stopped() || (r.changed() && !r.dragged()) {
                        set.end_set_parameter(&self.settings.amount);
                    }
                }
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if ui.button(if self.tuning { "Done" } else { "Fine-tune" }).clicked() {
                        self.tuning = !self.tuning;
                    }
                });
            });
            ui.add_space(6.0);

            if self.tuning {
                egui::Grid::new("tune").num_columns(4).spacing(Vec2::new(14.0, 10.0)).show(ui, |ui| {
                    ui.label("Notes line up to");
                    let mut grid = GRIDS.iter().position(|g| g.0 == song.grid).unwrap_or(0);
                    let names: Vec<_> = GRIDS.iter().enumerate().map(|(i, g)| (i, g.1)).collect();
                    pick(ui, "grid", 150.0, &mut grid, &names);
                    song.grid = GRIDS[grid].0.into();
                    ui.label("Fades go out on (CC)");
                    pick(ui, "fade", 150.0, &mut song.fade_cc, &FADES);
                    ui.end_row();
                    ui.label("Pedal comes in on (CC)");
                    ui.add(egui::DragValue::new(&mut song.pedal_in).range(0..=119));
                    ui.label("Pedal goes out on (CC)");
                    ui.add(egui::DragValue::new(&mut song.pedal_out).range(0..=119));
                    ui.end_row();
                });
                ui.add_space(6.0);
            }
            ui.separator();

            let bottom = 48.0;
            let room = ui.available_height() - bottom;
            if empty {
                ui.allocate_ui_with_layout(Vec2::new(ui.available_width(), room), Layout::top_down(Align::Center), |ui| {
                    ui.add_space(room * 0.2);
                    ui.label(bold(if listening { "Listening…" } else { "Play your song once" }, 26.0));
                    ui.add_space(6.0);
                    ui.label(RichText::new(if listening { "Stop when it’s been through the part you want fixed." } else { "Send each MIDI track here on a channel of its own. Midigen listens as they play,\nthen fixes them together." }).color(SOFT));
                    ui.add_space(14.0);
                    if ui.button("Or open a MIDI file").clicked() {
                        self.ask_file(false);
                    }
                });
            } else {
                ScrollArea::vertical().max_height(room).min_scrolled_height(room).auto_shrink(false).show(ui, |ui| {
                    let mut gone = None;
                    for part in &mut song.parts {
                        let told = says.iter().find(|s| s.0 == part.channel).map(|s| s.1.as_slice()).unwrap_or_default();
                        if self.part(ui, part, &instruments, told) {
                            gone = Some(part.channel);
                        }
                        ui.separator();
                    }
                    if let Some(c) = gone {
                        song.parts.retain(|p| p.channel != c);
                        self.open = None;
                    }
                });
            }
            ui.with_layout(Layout::bottom_up(Align::Min), |ui| {
                ui.horizontal(|ui| {
                    if !empty {
                        if ui.button("Open a MIDI file").clicked() {
                            self.ask_file(false);
                        }
                        if ui.button("Save fixed MIDI").clicked() {
                            self.ask_file(true);
                        }
                        if ui.button(if self.clearing { "Clear everything?" } else { "Clear" }).clicked() {
                            if self.clearing {
                                song.clear();
                                self.open = None;
                            }
                            self.clearing = !self.clearing;
                        }
                    }
                    let said = if listening && !empty { "Listening…" } else { &message };
                    ui.add(egui::Label::new(RichText::new(said).color(SOFT)).truncate()).on_hover_text(message.as_str());
                });
            });
        });

        if was != (song.parts.clone(), song.grid.clone(), song.pedal_in, song.pedal_out, song.fade_cc) {
            let mut real = self.settings.song.lock().unwrap();
            // The worker may have heard more in the meantime; its notes win, the user's choices stand
            if real.rev == song.rev || song.parts.is_empty() || song.parts.len() < was.0.len() {
                *real = song;
            } else {
                (real.grid, real.pedal_in, real.pedal_out, real.fade_cc) = (song.grid, song.pedal_in, song.pedal_out, song.fade_cc);
                for p in &song.parts {
                    if let Some(q) = real.parts.iter_mut().find(|q| q.channel == p.channel) {
                        (q.inst, q.pedal, q.fades, q.early) = (p.inst.clone(), p.pedal, p.fades, p.early);
                    }
                }
            }
            real.touch();
        }
    }
}

impl Window {
    /// Draws one part. Returns true if it's to be removed.
    fn part(&mut self, ui: &mut egui::Ui, part: &mut Part, instruments: &[Instrument], says: &[String]) -> bool {
        let mut remove = false;
        let open = self.open == Some(part.channel);
        let now = instruments.iter().find(|i| i.id == part.inst);
        ui.horizontal(|ui| {
            ui.allocate_ui_with_layout(Vec2::new(190.0, 32.0), Layout::left_to_right(Align::Center), |ui| {
                ui.set_min_width(190.0);
                ui.add(egui::Label::new(bold(&part.name, 15.0)).truncate()).on_hover_text(format!("Channel {}", part.channel));
            });
            ComboBox::from_id_salt(("inst", part.channel)).width(220.0).height(230.0).selected_text(now.map_or("Working it out", |i| &i.name)).show_ui(ui, |ui| {
                for i in instruments {
                    ui.selectable_value(&mut part.inst, i.id.clone(), &i.name);
                }
            });
            let n = part.notes.len();
            ui.label(RichText::new(format!("{n} note{}", if n == 1 { "" } else { "s" })).color(SOFT));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui.button(if open { "Less" } else { "More" }).clicked() {
                    self.open = if open { None } else { Some(part.channel) };
                }
            });
        });
        if let Some(first) = says.first() {
            let shown = if open { says.join("\n") } else { first.clone() };
            ui.add(egui::Label::new(RichText::new(shown).color(SOFT).size(14.0)).wrap().sense(Sense::hover()));
        }
        if open {
            ui.horizontal(|ui| {
                if now.is_some_and(|i| i.pedal) {
                    ui.checkbox(&mut part.pedal, "Fix the pedal");
                }
                if let Some(i) = now.filter(|i| i.shaped) {
                    ui.label(if i.fades { "Fades and phrasing" } else if part.inst == "guitar" { "Strumming" } else { "Note lengths" });
                    pick(ui, ("fades", part.channel), 100.0, &mut part.fades, &STRENGTH);
                }
                ui.label("Sound starts late by").on_hover_text("For slow samples, such as soft strings. Notes are sent this much sooner.");
                ui.add(egui::DragValue::new(&mut part.early).range(0..=400).suffix(" ms"));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| remove = ui.button("Remove").clicked());
            });
        }
        remove
    }
}
