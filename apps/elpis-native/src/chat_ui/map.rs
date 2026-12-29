//! One diagram for each user-created pair. The path opens the actual mailbox.
use super::{Action, Theme};
use crate::chat_state::{Chat, ChatState};
use crate::mail::{Mail, Note};
use crate::session::PeerPermission;
use eframe::egui::{
    self, Align, Button, Frame, Id, Key, Label, Layout, Margin, Modifiers, Rect, RichText,
    ScrollArea, Sense, Ui, pos2, vec2,
};

#[derive(Default)]
pub struct Map {
    open: Option<usize>,
}

fn title<'a>(state: &'a ChatState, id: &str) -> &'a str {
    state.chats.iter().find(|chat| chat.id == id).map_or("Unknown chat", |chat| &chat.title)
}

pub fn permission(ui: &mut Ui, state: &ChatState, question: &PeerPermission) -> Option<bool> {
    let from = title(state, &question.from);
    let to = title(state, &question.to);
    let theme=Theme::new(ui);
    let decision = egui::Modal::new(Id::unique(("peer-approval",question.turn)))
        .frame(Frame::new().fill(theme.surface).stroke((1.0,theme.edge)).corner_radius(12).inner_margin(20))
        .show(ui.ctx(), |ui| {
        ui.set_width(386.0);
        let heading=if question.text.is_some() { "Send a message?" } else { "Check the inbox?" };
        ui.label(RichText::new(heading).color(theme.ink).strong().size(19.0));
        ui.add_space(9.0);
        let description=if question.text.is_some() { format!("From {from} to {to}") }
            else {format!("{from} wants to read notes from {to}.")};
        ui.label(RichText::new(description).color(theme.ink).size(14.0));
        if let Some(body) = &question.text {
            ui.add_space(9.0);
            Frame::new().fill(theme.canvas).corner_radius(7).inner_margin(12).show(ui, |ui|{
                ui.set_min_width(ui.available_width());
                ScrollArea::vertical().max_height(115.0).show(ui, |ui| {
                    ui.add(Label::new(RichText::new(body).color(theme.ink).size(15.0)).wrap().selectable(true));
                });
            });
        }
        ui.add_space(18.0);
        let mut allow=None;
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            let ok=Button::new(RichText::new("Allow once").color(egui::Color32::from_gray(20)).strong().size(14.0))
                .fill(super::AMBER).corner_radius(7);
            if ui.add_sized([116.0,34.0],ok).on_hover_text("Ctrl+Shift+Y").clicked()
                || ui.input_mut(|i|i.consume_key(Modifiers::CTRL|Modifiers::SHIFT,Key::Y)) {
                allow=Some(true);
            }
            let no=Button::new(RichText::new("Decline").color(theme.ink).size(14.0))
                .fill(theme.surface).stroke((1.0,theme.edge)).corner_radius(7);
            if ui.add_sized([88.0,34.0],no).clicked() {allow=Some(false);}
        });
        allow
    });
    decision.inner.or_else(|| decision.should_close().then_some(false))
}

impl Map {
    pub fn show(&mut self, ui: &mut Ui, state: &mut ChatState, mail: Option<&Mail>) -> Option<Action> {
        let theme=Theme::new(ui);
        let mut change=None;
        let mut create=false;
        let mut close=ui.input_mut(|i|i.consume_key(Modifiers::NONE,Key::Escape));
        let mut selected=None;
        egui::CentralPanel::default().frame(Frame::new().fill(theme.canvas).inner_margin(Margin::symmetric(22,16))).show(ui,|ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new("Agent map").strong().size(20.0));
                ui.with_layout(Layout::right_to_left(Align::Center),|ui|{
                    if ui.button("Back to chat").clicked(){change=Some(Action::ShowChat);}
                    create=ui.button("New pair").on_hover_text("Create two linked chats under the selected conversation (Ctrl+Shift+P)").clicked();
                });
            });
            ui.add_space(9.0);
            ui.separator();
            let mut pairs=Vec::new();
            for (index,chat) in state.chats.iter().enumerate() {
                if let Some(pair)=&chat.pair
                    && let Some(other)=state.chats.iter().position(|c| c.id==pair.peer)
                    && index<other {
                    pairs.push((index,other,pair.parent.as_str()));
                }
            }
            if pairs.is_empty(){
                ui.add_space(60.0);
                ui.vertical_centered(|ui| {
                    ui.heading("Let two agents compare notes");
                    ui.add_space(10.0);
                    ui.label("Choose New pair, then give each chat a task.");
                    ui.label("Only the two agents you pair can use their shared mailbox.");
                });
                return;
            }
            pairs.sort_by_key(|(a,b,_)| !(state.selected==*a || state.selected==*b));
            ScrollArea::vertical().auto_shrink([false,false]).id_salt("agent-map").show(ui,|ui| {
                for (a,b,parent) in pairs {
                    let left=&state.chats[a];
                    let right=&state.chats[b];
                    let notes=mail.map(|host|host.messages(&left.id,&right.id)).unwrap_or_default();
                    let open=self.open==Some(a);
                    ui.push_id(a,|ui|{
                        let width=ui.available_width();
                        let (bounds,_)=ui.allocate_exact_size(vec2(width,190.0),Sense::hover());
                        let center=bounds.center().x;
                        let y=bounds.top()+132.0;
                        let mid=pos2(center,y);
                        let gap=(width*0.29).clamp(106.0,164.0);
                        let card_width=((width-gap)*0.5).min(264.0);
                        let node=|dir:f32|Rect::from_center_size(pos2(center+dir*(gap+card_width)*0.5,y),vec2(card_width,62.0));
                        let root=Rect::from_center_size(pos2(center,bounds.top()+44.0),vec2(width.min(248.0),42.0));
                        let a_box=node(-1.0);
                        let b_box=node(1.0);
                        let line=|p,q|{ui.painter().line_segment([p,q],(1.5,theme.edge));};
                        let branch=pos2(center,root.bottom()+17.0);
                        line(root.center_bottom(),branch);
                        for card in [a_box,b_box]{
                            let elbow=pos2(card.center().x,branch.y);
                            line(branch,elbow);
                            line(elbow,card.center_top());
                        }
                        let mark=if notes.is_empty(){theme.muted}else{theme.accent_text};
                        ui.painter().line_segment([a_box.right_center(),b_box.left_center()],(2.0,mark));
                        if card(ui,root,title(state,parent),&theme).clicked(){
                            selected=state.chats.iter().position(|c|c.id==parent);
                        }
                        for (i,rect,chat) in [(a,a_box,left),(b,b_box,right)] {
                            if card(ui,rect,&chat.title,&theme).clicked(){selected=Some(i);}
                        }
                        let caption=match notes.len() {0=>"No notes".to_owned(),1=>"1 note".into(),n=>format!("{n} notes")};
                        let bridge=Rect::from_center_size(mid,vec2(gap-8.0,40.0));
                        let hit=ui.put(bridge,Button::new(RichText::new(caption).color(mark)).corner_radius(18).fill(theme.surface).stroke((1.0,mark)))
                            .on_hover_text("Inspect messages between these agents");
                        if hit.clicked(){self.open=if open{None}else{Some(a)};}
                        if open {
                            ui.horizontal(|ui|{
                                ui.label(RichText::new("Messages").size(16.0).strong());
                                ui.with_layout(Layout::right_to_left(Align::Center),|ui|{close |=ui.button("Close").clicked();});
                            });
                            if notes.is_empty(){
                                ui.label("Ask one agent to send a note, then ask its partner to check the inbox.");
                            }
                            for note in notes.iter().rev() { note_row(ui,left,right,note,&theme); }
                        } else {
                            ui.vertical_centered(|ui|{
                                ui.label(RichText::new("Select the connection to read messages").color(theme.muted).size(13.0));
                            });
                        }
                        ui.add_space(12.0);
                        ui.separator();
                    });
                }
            });
        });
        if close && self.open.take().is_none() { change=Some(Action::ShowChat); }
        if create {state.new_pair(); change=Some(Action::ShowChat);}
        else if let Some(index)=selected {state.select(index); change=Some(Action::ShowChat);}
        change
    }
}

fn card(ui:&mut Ui,rect:Rect,title:&str,theme:&Theme)->egui::Response{
    ui.put(rect,Button::new(RichText::new(title).size(14.0)).truncate()
        .fill(theme.surface).stroke((1.0,theme.edge)).corner_radius(8))
        .on_hover_text(format!("Open {title}"))
}

fn note_row(ui:&mut Ui,left:&Chat,right:&Chat,note:&Note,theme:&Theme){
    let (from,to)=if note.from==left.id {(left,right)}else{(right,left)};
    let status=if note.read {"Read"} else {"Sent"};
    let stamp=format!("{:02}:{:02} UTC · {status}",(note.sent/3600)%24,(note.sent/60)%60);
    ui.add_space(7.0);
    Frame::new().fill(theme.surface).stroke((1.0,theme.edge)).corner_radius(8).inner_margin(13).show(ui,|ui|{
        ui.set_min_width(ui.available_width());
        ui.horizontal(|ui|{
            ui.with_layout(Layout::right_to_left(Align::Center),|ui|{
                ui.label(RichText::new(stamp).size(12.0).color(theme.muted));
                ui.with_layout(Layout::left_to_right(Align::Center),|ui|{
                    ui.add(Label::new(RichText::new(format!("{} to {}",from.title,to.title)).color(theme.accent_text).strong()).truncate());
                });
            });
        });
        ui.add_space(5.0);
        ui.label(RichText::new(&note.text).size(15.0));
    });
}
