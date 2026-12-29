//! A single native window for FX. The normal chat, draft writer and engine
//! drive the same egui view. The display only wakes for events or a repaint.
use crate::Desktop;
use crate::paint::Painter;
use eframe::egui::{Context, ViewportBuilder, ViewportCommand, ViewportEvent, ViewportId};
use egui_winit::State;
use egui_winit::winit::{
    application::ApplicationHandler,
    event::WindowEvent,
    event_loop::{ActiveEventLoop, ControlFlow, EventLoop},
    window::{Window, WindowId},
};
use std::error::Error;
use std::num::NonZeroU32;
use std::rc::Rc;
use std::time::Instant;

struct WindowState {
    surface: softbuffer::Surface<Rc<Window>, Rc<Window>>,
    input: State,
    painter: Painter,
    closing: bool,
}

impl WindowState {
    fn open(
        el: &ActiveEventLoop,
        ctx: &Context,
        viewport: &ViewportBuilder,
    ) -> Result<Self, Box<dyn Error>> {
        let window = Rc::new(egui_winit::create_window(ctx, el, viewport)?);
        let display = softbuffer::Context::new(window.clone())?;
        let surface = softbuffer::Surface::new(&display, window.clone())?;
        let mut input = State::new(
            ctx.clone(),
            ViewportId::ROOT,
            window.as_ref(),
            Some(window.scale_factor() as f32),
            window.theme(),
            Some(8192),
        );
        let info = input
            .egui_input_mut()
            .viewports
            .entry(ViewportId::ROOT)
            .or_default();
        egui_winit::update_viewport_info(info, ctx, &window, true);
        window.request_redraw();
        Ok(Self {
            surface,
            input,
            painter: Painter::default(),
            closing: false,
        })
    }

    fn draw(
        &mut self,
        el: &ActiveEventLoop,
        ctx: &Context,
        app: &mut Desktop,
    ) -> Result<(), Box<dyn Error>> {
        let window = self.surface.window().clone();
        let size = window.inner_size();
        let (Some(width), Some(height)) =
            (NonZeroU32::new(size.width), NonZeroU32::new(size.height))
        else {
            return Ok(());
        };
        self.surface.resize(width, height)?;
        let mut buffer = self.surface.buffer_mut()?;
        let mut raw = self.input.take_egui_input(&window);
        let info = raw.viewports.entry(ViewportId::ROOT).or_default();
        egui_winit::update_viewport_info(info, ctx, &window, false);
        if self.closing {
            info.events.push(ViewportEvent::Close);
        }
        let output = ctx.run_ui(raw, |ui| app.frame(ui));
        let meshes = ctx.tessellate(output.shapes, output.pixels_per_point);
        buffer.fill(0);
        self.painter.paint(
            &mut buffer,
            size.width as usize,
            size.height as usize,
            output.pixels_per_point,
            &meshes,
            output.textures_delta,
        )?;
        window.pre_present_notify();
        buffer.present()?;
        self.input
            .handle_platform_output_with_event_loop(&window, el, output.platform_output);
        for (id, viewport) in output.viewport_output {
            if id != ViewportId::ROOT {
                continue;
            }
            let mut commands = Vec::new();
            for command in viewport.commands {
                match command {
                    ViewportCommand::Close => self.closing = true,
                    ViewportCommand::CancelClose => self.closing = false,
                    other => commands.push(other),
                }
            }
            let info = self.input.egui_input_mut().viewports.entry(id).or_default();
            egui_winit::process_viewport_commands(ctx, info, commands, &window, &mut Vec::new());
        }
        if self.closing {
            el.exit();
        }
        Ok(())
    }
}

struct Preview {
    app: Desktop,
    ctx: Context,
    viewport: ViewportBuilder,
    state: Option<WindowState>,
    wake: Option<Instant>,
    error: Option<Box<dyn Error>>,
}

impl ApplicationHandler<Instant> for Preview {
    fn resumed(&mut self, el: &ActiveEventLoop) {
        if self.state.is_some() {
            return;
        }
        match WindowState::open(el, &self.ctx, &self.viewport) {
            Ok(state) => self.state = Some(state),
            Err(err) => {
                self.error = Some(err);
                el.exit();
            }
        }
    }

    fn window_event(&mut self, el: &ActiveEventLoop, id: WindowId, event: WindowEvent) {
        let Some(state) = self.state.as_mut() else {
            return;
        };
        let window = state.surface.window().clone();
        if id != window.id() {
            return;
        }
        let response = state.input.on_window_event(&window, &event);
        if matches!(event, WindowEvent::CloseRequested) {
            state.closing = true;
        }
        if matches!(event, WindowEvent::RedrawRequested) {
            self.wake = None;
            if let Err(err) = state.draw(el, &self.ctx, &mut self.app) {
                self.error = Some(err);
                el.exit();
            }
        } else if response.repaint {
            window.request_redraw();
        }
    }

    fn user_event(&mut self, _: &ActiveEventLoop, at: Instant) {
        self.wake = Some(self.wake.map_or(at, |next| next.min(at)));
    }

    fn about_to_wait(&mut self, el: &ActiveEventLoop) {
        let Some(at) = self.wake else {
            el.set_control_flow(ControlFlow::Wait);
            return;
        };
        if at > Instant::now() {
            el.set_control_flow(ControlFlow::WaitUntil(at));
        } else if let Some(state) = &self.state {
            self.wake = None;
            state.surface.window().request_redraw();
            el.set_control_flow(ControlFlow::Wait);
        }
    }
}

pub fn run(app: Desktop, ctx: Context, viewport: ViewportBuilder) -> Result<(), Box<dyn Error>> {
    let event_loop = EventLoop::<Instant>::with_user_event().build()?;
    let proxy = event_loop.create_proxy();
    ctx.set_request_repaint_callback(move |request| {
        if let Some(at) = Instant::now().checked_add(request.delay) {
            let _ = proxy.send_event(at);
        }
    });
    let mut preview = Preview {
        app,
        ctx,
        viewport,
        state: None,
        wake: None,
        error: None,
    };
    event_loop.run_app(&mut preview)?;
    match preview.error {
        Some(err) => Err(err),
        None => Ok(()),
    }
}
