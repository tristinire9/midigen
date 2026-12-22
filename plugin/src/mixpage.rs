//! The Mix and Master pages.
use crate::advice::{Advice, Advisor, Ask, Mix, Named, Region, Track};
use crate::desk::{self, Strip};
use crate::window::{FIELD, GREEN, INK, LINE, PINK, SOFT, bold, menu_button};
use egui::text::{LayoutJob, TextFormat};
use egui::{self, Align, ComboBox, FontFamily, FontId, Label, Layout, Margin, Rect, RichText, ScrollArea, Sense, Stroke, Vec2, pos2};
use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

/// Room for the scroll bar, which is drawn over what it scrolls
pub const BAR: f32 = 14.0;

#[derive(Default)]
pub struct MixPages {
    advisor: Option<Advisor>,
    strips: Vec<Arc<Strip>>,
    looked: Option<Instant>,
    asked: Option<Instant>,
    /// What the last advice was for, to leave it alone while nothing changes
    was: Vec<String>,
    /// Tracks ticked by hand, when not following Studio One's selection
    picked: HashSet<u64>,
    by_hand: bool,
    /// The master step that's open
    open: Option<String>,
}

pub fn soft(ui: &mut egui::Ui, text: impl Into<String>) {
    ui.add(Label::new(RichText::new(text).color(SOFT).size(14.0)).wrap());
}

fn facts(ui: &mut egui::Ui, list: &[(String, String)]) {
    ui.horizontal_wrapped(|ui| {
        ui.spacing_mut().item_spacing.x = 5.0;
        for (name, value) in list {
            // One label for both, so they stay together when the row wraps
            let mut both = LayoutJob::default();
            let look = |family, color| TextFormat { font_id: FontId::new(14.0, family), color, ..Default::default() };
            both.append(name, 0.0, look(FontFamily::Proportional, SOFT));
            both.append(value, 5.0, look(FontFamily::Name("bold".into()), INK));
            ui.add(Label::new(both).extend());
            ui.add_space(9.0);
        }
    });
}

/// A small picture of a track's tone, low to high, leaning so a balanced mix would look level
fn tone(ui: &mut egui::Ui, bands: &[f64]) {
    let (area, _) = ui.allocate_exact_size(Vec2::new(ui.available_width(), 34.0), Sense::hover());
    let up: Vec<f32> = bands.iter().enumerate().map(|(i, b)| (b + 2.0 * (i as f64 - 16.0) / 3.0) as f32).collect();
    let top = up.iter().copied().fold(f32::MIN, f32::max);
    let wide = area.width() / up.len().max(1) as f32;
    for (i, b) in up.iter().enumerate() {
        let tall = ((b - top + 36.0) / 36.0).clamp(0.03, 1.0) * area.height();
        let x = area.left() + wide * i as f32;
        ui.painter().rect_filled(Rect::from_min_max(pos2(x, area.bottom() - tall), pos2(x + wide - 2.0, area.bottom())), 1.0, SOFT.gamma_multiply(0.6));
    }
}

/// How far each part of the spectrum is from the average record
fn regions(ui: &mut egui::Ui, list: &[Region]) {
    ui.horizontal(|ui| {
        for r in list {
            ui.vertical(|ui| {
                ui.set_width(100.0);
                ui.label(RichText::new(&r.name).color(SOFT).size(13.0));
                let (area, _) = ui.allocate_exact_size(Vec2::new(92.0, 10.0), Sense::hover());
                let (mid, y) = (area.center().x, area.center().y);
                ui.painter().hline(area.x_range(), y, Stroke::new(1.0, LINE));
                let to = mid + (r.off / 10.0).clamp(-1.0, 1.0) as f32 * area.width() / 2.0;
                let colour = if r.off.abs() > 4.0 { PINK } else { GREEN };
                ui.painter().rect_filled(Rect::from_min_max(pos2(mid.min(to) - 1.0, area.top()), pos2(mid.max(to) + 1.0, area.bottom())), 2.0, colour);
            });
        }
    });
}

pub fn choose(ui: &mut egui::Ui, id: impl std::hash::Hash + std::fmt::Debug, width: f32, now: &str, list: &[Named]) -> Option<String> {
    let mut picked = None;
    let shown = list.iter().find(|n| n.id == now).map_or(if now.is_empty() { "Pick one" } else { "Other" }, |n| n.name.as_str());
    ComboBox::from_id_salt(id).width(width).height(260.0).truncate().selected_text(shown).show_ui(ui, |ui| {
        for n in list {
            if ui.selectable_label(n.id == now, &n.name).clicked() {
                picked = Some(n.id.clone());
            }
        }
    });
    picked
}

fn empty(ui: &mut egui::Ui, title: &str, text: &str) {
    ui.add_space(ui.available_height() * 0.22);
    ui.vertical_centered(|ui| {
        ui.label(bold(title, 26.0));
        ui.add_space(6.0);
        ui.label(RichText::new(text).color(SOFT));
    });
}

impl MixPages {
    /// Stops the advice thread while no page needs it. The host may unload the plug-in next.
    pub fn rest(&mut self) {
        self.advisor = None;
        self.strips.clear();
        (self.looked, self.asked) = (None, None);
        self.was.clear();
    }

    /// Asks again when something has changed, and not too often
    fn ask(&mut self, state: Vec<String>, what: impl FnOnce() -> Ask) {
        let advisor = self.advisor.get_or_insert_default();
        if advisor.busy() || self.was == state || self.asked.is_some_and(|t| t.elapsed() < Duration::from_millis(400)) {
            return;
        }
        self.was = state;
        self.asked = Some(Instant::now());
        advisor.ask(what());
    }

    fn advice(&mut self) -> Advice {
        self.advisor.get_or_insert_default().view()
    }

    /// Draws a page. Returns true to go back to the menu.
    pub fn ui(&mut self, ui: &mut egui::Ui, master: bool) -> bool {
        if self.looked.is_none_or(|t| t.elapsed() > Duration::from_millis(250)) {
            self.strips = desk::strips();
            self.looked = Some(Instant::now());
        }
        if master { self.master(ui) } else { self.mix(ui) }
    }

    fn mix(&mut self, ui: &mut egui::Ui) -> bool {
        let mut back = false;
        let tracks: Vec<_> = self.strips.iter().filter(|s| !s.is_main()).cloned().collect();
        let selected = |s: &Strip| s.info.lock().unwrap().selected;
        let can_follow = tracks.iter().any(|s| selected(s).is_some());
        let follow = can_follow && !self.by_hand;
        let chosen: Vec<bool> = tracks.iter().map(|s| if follow { selected(s) == Some(true) } else { self.picked.contains(&s.id) }).collect();
        // With nothing chosen, everything is
        let all = !chosen.contains(&true);

        ui.horizontal(|ui| {
            back = menu_button(ui);
            ui.label(bold("Mix", 20.0));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if !tracks.is_empty() && ui.button("Measure again").on_hover_text("Forgets what was heard, so you can play the song after making changes.").clicked() {
                    tracks.iter().for_each(|s| s.forget());
                }
                if can_follow {
                    let mut f = !self.by_hand;
                    if ui.checkbox(&mut f, "Follow Studio One’s selection").changed() {
                        self.by_hand = !f;
                        self.picked = tracks.iter().zip(&chosen).filter(|x| *x.1).map(|x| x.0.id).collect();
                    }
                }
            });
        });
        ui.separator();
        if tracks.is_empty() {
            empty(ui, "Put Midigen Mix on your tracks", "Drag it from Effects to the end of each track’s inserts, after EQ and compression.\nThen play the song through once.");
            return back;
        }

        let state = tracks.iter().zip(&chosen).map(|(s, c)| format!("{} {c} {all} {} {:?} {:?}", s.id, s.rev.load(Ordering::Relaxed), s.info.lock().unwrap(), s.notes.lock().unwrap())).collect();
        self.ask(state, || Ask::Mix(tracks.iter().cloned().zip(chosen.iter().map(|c| all || *c)).collect()));
        let v = self.advice();

        ui.horizontal_top(|ui| {
            let tall = ui.available_height();
            ui.allocate_ui_with_layout(Vec2::new(190.0, tall), Layout::top_down(Align::Min), |ui| {
                ui.set_width(190.0);
                self.side(ui, &tracks, &chosen, follow, v.mix.as_deref());
            });
            ui.separator();
            ui.vertical(|ui| {
                if !v.trouble.is_empty() {
                    soft(ui, &v.trouble);
                }
                ScrollArea::vertical().id_salt("pointers").auto_shrink(false).show(ui, |ui| {
                    ui.set_max_width(ui.available_width() - BAR);
                    let Some(m) = v.mix else { return };
                    if all {
                        soft(ui, if follow { "No track with Midigen Mix is selected, so here are all of them." } else { "Tick tracks on the left to see only those." });
                    }
                    for t in &m.tracks {
                        if let Some(role) = track(ui, t, &v.roles) && let Some(s) = tracks.iter().find(|s| s.id == t.id) {
                            s.notes.lock().unwrap().role = role;
                        }
                    }
                });
            });
        });
        back
    }

    /// The list of tracks, and how the groups balance
    fn side(&mut self, ui: &mut egui::Ui, tracks: &[Arc<Strip>], chosen: &[bool], follow: bool, m: Option<&Mix>) {
        let balance = m.map(|m| m.balance.as_slice()).unwrap_or_default();
        let below = if balance.is_empty() { 100.0 } else { 44.0 + 24.0 * balance.len() as f32 };
        ScrollArea::vertical().id_salt("tracks").max_height((ui.available_height() - below).max(80.0)).auto_shrink(false).show(ui, |ui| {
            ui.spacing_mut().item_spacing.y = 2.0;
            for (s, on) in tracks.iter().zip(chosen) {
                let heard = s.rev.load(Ordering::Relaxed) > 0 && !s.take.lock().unwrap().slices.is_empty();
                let name = RichText::new(s.name()).color(if heard { INK } else { SOFT });
                if follow {
                    let fill = if *on { FIELD } else { egui::Color32::TRANSPARENT };
                    egui::Frame::new().fill(fill).corner_radius(6.0).inner_margin(Margin::symmetric(10, 5)).show(ui, |ui| {
                        ui.set_width(160.0);
                        ui.add(Label::new(name).truncate());
                    });
                } else {
                    let mut now = *on;
                    if ui.checkbox(&mut now, name).changed() {
                        if now { self.picked.insert(s.id); } else { self.picked.remove(&s.id); }
                    }
                }
            }
        });
        ui.separator();
        ui.spacing_mut().item_spacing.y = 4.0;
        if balance.is_empty() {
            soft(ui, m.map_or("Play the song so Midigen can listen.", |m| m.note.as_str()));
        } else {
            ui.label(bold("Balance, usual in grey", 13.0)).on_hover_text("Loudness of each group against the whole mix, in LU. The usual levels are the average of 62 mixed pop and rock songs.");
            ui.spacing_mut().interact_size.y = 18.0;
            for b in balance {
                ui.horizontal(|ui| {
                    ui.label(RichText::new(&b.name).size(14.0));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        ui.label(RichText::new(format!("{:.0}", b.at)).color(SOFT).size(14.0));
                        ui.label(RichText::new(format!("{:.0}", b.now)).color(if (b.now - b.at).abs() > b.spread * 1.5 { PINK } else { INK }).size(14.0));
                    });
                });
            }
        }
    }

    fn master(&mut self, ui: &mut egui::Ui) -> bool {
        let mut back = false;
        let main = self.strips.iter().find(|s| s.is_main()).cloned();
        let notes = main.as_ref().map(|s| s.notes.lock().unwrap().clone()).unwrap_or_default();
        let goal = if notes.goal.is_empty() { "streaming".to_string() } else { notes.goal.clone() };
        let v = self.advice();
        ui.horizontal(|ui| {
            back = menu_button(ui);
            ui.label(bold("Master", 20.0));
            let Some(s) = &main else { return };
            ui.add_space(8.0);
            ui.label("Aim for");
            if let Some(g) = choose(ui, "goal", 230.0, &goal, &v.goals) {
                s.notes.lock().unwrap().goal = g;
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui.button("Measure again").on_hover_text("Forgets what was heard, so you can play the song after making changes.").clicked() {
                    s.forget();
                }
                if !notes.done.is_empty() && ui.button("Untick all").clicked() {
                    s.notes.lock().unwrap().done.clear();
                }
            });
        });
        ui.separator();
        let Some(s) = main else {
            empty(ui, "Put Midigen Mix on the main output", "Drag it from Effects to the Main channel, in the Post section, after everything else.\nThen play the song through once.");
            if !self.strips.is_empty() {
                ui.add_space(14.0);
                ui.vertical_centered(|ui| {
                    ui.menu_button("It’s already there", |ui| {
                        for s in &self.strips {
                            if ui.button(s.name()).clicked() {
                                s.notes.lock().unwrap().main = true;
                                ui.close();
                            }
                        }
                    });
                });
            }
            return back;
        };
        self.ask(vec![format!("master {} {} {goal}", s.id, s.rev.load(Ordering::Relaxed))], || Ask::Master(s.clone(), goal.clone()));
        let Some(m) = v.master else { return back };

        let left = m.steps.iter().filter(|x| !notes.done.contains(&x.id)).count();
        ui.horizontal(|ui| {
            if m.facts.is_empty() {
                soft(ui, "Play the song through so Midigen can check each step.");
            } else {
                facts(ui, &m.facts);
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| ui.label(bold(if left == 0 { "All done".into() } else { format!("{} of {} done", m.steps.len() - left, m.steps.len()) }, 14.0)));
        });
        let next = m.steps.iter().find(|x| !notes.done.contains(&x.id)).map(|x| x.id.clone());
        let open = self.open.clone().or(next);
        ScrollArea::vertical().id_salt("steps").auto_shrink(false).show(ui, |ui| {
            ui.set_max_width(ui.available_width() - BAR);
            for (i, x) in m.steps.iter().enumerate() {
                let is_open = open.as_deref() == Some(x.id.as_str());
                let mut done = notes.done.contains(&x.id);
                ui.horizontal(|ui| {
                    if ui.checkbox(&mut done, "").changed() {
                        let mut n = s.notes.lock().unwrap();
                        n.done.retain(|d| *d != x.id);
                        if done {
                            n.done.push(x.id.clone());
                        }
                        self.open = None; // on to the next one
                    }
                    let title = bold(format!("{}. {}", i + 1, x.title), 16.0).color(if done { SOFT } else { INK });
                    if ui.add(Label::new(title).sense(Sense::click())).clicked() {
                        self.open = if is_open { Some(String::new()) } else { Some(x.id.clone()) };
                    }
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        let (text, colour) = match x.status.as_str() {
                            "good" => ("Looks good", GREEN),
                            "look" => ("Needs a look", PINK),
                            "you" => ("Up to you", SOFT),
                            _ => ("Not heard yet", SOFT),
                        };
                        ui.label(RichText::new(text).color(colour).size(14.0));
                    });
                });
                if is_open {
                    ui.indent(&x.id, |ui| {
                        if !x.says.is_empty() {
                            ui.add(Label::new(RichText::new(&x.says).color(if x.status == "look" { PINK } else { INK })).wrap());
                        }
                        soft(ui, &x.how);
                        if x.id == "tone" && !m.regions.is_empty() {
                            regions(ui, &m.regions);
                        }
                    });
                }
                ui.separator();
            }
        });
        back
    }
}

/// Draws one track's pointers. Returns a new role if the user picked one.
fn track(ui: &mut egui::Ui, t: &Track, roles: &[Named]) -> Option<String> {
    let mut role = None;
    ui.horizontal(|ui| {
        ui.allocate_ui_with_layout(Vec2::new(ui.available_width() - 200.0, 32.0), Layout::left_to_right(Align::Center), |ui| {
            ui.add(Label::new(bold(&t.name, 18.0)).truncate());
        });
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| role = choose(ui, ("role", t.id), 175.0, &t.role, roles));
    });
    if t.waiting {
        soft(ui, "Nothing heard yet. Play a part of the song where it’s playing.");
    } else {
        facts(ui, &t.facts);
        tone(ui, &t.bands);
        if t.points.is_empty() {
            soft(ui, "Nothing stands out. If it sounds right, leave it alone.");
        }
        for p in &t.points {
            ui.add_space(2.0);
            ui.horizontal_top(|ui| {
                ui.allocate_ui_with_layout(Vec2::new(94.0, 20.0), Layout::left_to_right(Align::Min), |ui| {
                    ui.set_min_width(94.0);
                    ui.label(bold(&p.area, 14.0).color(PINK));
                });
                ui.vertical(|ui| {
                    ui.spacing_mut().item_spacing.y = 3.0;
                    ui.add(Label::new(&p.text).wrap());
                    soft(ui, &p.how);
                });
            });
        }
    }
    ui.add_space(4.0);
    ui.separator();
    role
}
