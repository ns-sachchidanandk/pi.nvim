---@brief [[
--- The embedded pi terminal: one pi process per nvim instance (1:1).
---
--- pi runs as a real terminal job (vim.fn.termopen) — the genuine pi TUI,
--- no emulation. The terminal buffer is shown in a configurable window
--- position: "float" (default), "left", "right" or "bottom". When
--- snacks.nvim is installed the window is a `Snacks.win` (same machinery
--- as snacks.lazygit / snacks.terminal, including full-screen floats with
--- width/height = 0); otherwise a plain nvim float/split fallback is used.
--- Hiding the window keeps the job (and the pi session) alive.
---
--- Spawn command:
---   pi --extension <plugin>/pi-extension/nvim-bridge.ts [--continue] <pi_args>
--- with env PI_NVIM_SOCK=<private socket path> so the bridge extension
--- listens on a deterministic socket this nvim instance connects to.
---@brief ]]
---@module 'pinvim.terminal'
local M = {}

local utils = require("pinvim.utils")

---@class PiTerminalState
---@field cfg PiNvimConfig|nil
---@field buf integer|nil      terminal buffer handle
---@field win integer|nil      window handle (nil when hidden)
---@field swin snacks.win|nil  snacks window object (when snacks.nvim is used)
---@field job integer|nil      nvim job id
---@field alive boolean        pi process is running
---@field sock_path string|nil private bridge socket path
---@field continue boolean     spawn mode of the current/last job (-c)
---@field on_spawn fun()|nil   called after each successful spawn
---@field on_exit_cb fun()|nil called when the pi process exits
M.state = {
  cfg = nil,
  buf = nil,
  win = nil,
  swin = nil,
  job = nil,
  alive = false,
  sock_path = nil,
  continue = false,
  on_spawn = nil,
  on_exit_cb = nil,
}

-- ---- paths -----------------------------------------------------------

--- Plugin root (…/pi.nvim) derived from this file's location.
---@return string
local function plugin_root()
  local src = debug.getinfo(1, "S").source
  if src:sub(1, 1) == "@" then
    src = src:sub(2)
  end
  return vim.fn.fnamemodify(src, ":h:h:h")
end

--- Absolute path of the bundled nvim-bridge pi extension.
---@return string
function M.extension_path()
  return plugin_root() .. "/pi-extension/nvim-bridge.ts"
end

--- Private socket path of the current/last pi spawn.
--- A fresh path is generated per spawn (see spawn()) so a dying pi process
--- can never unlink the socket file of its replacement.
---@return string
function M.socket_path()
  if not M.state.sock_path then
    local dir = vim.fn.stdpath("state") .. "/pinvim"
    vim.fn.mkdir(dir, "p")
    M.state.sock_path = dir .. "/nvim-" .. vim.fn.getpid() .. ".sock"
  end
  return M.state.sock_path
end

local spawn_counter = 0

--- Generate a fresh unique socket path for the next spawn.
---@return string
local function fresh_socket_path()
  spawn_counter = spawn_counter + 1
  local dir = vim.fn.stdpath("state") .. "/pinvim"
  vim.fn.mkdir(dir, "p")
  M.state.sock_path = dir .. "/nvim-" .. vim.fn.getpid() .. "-" .. spawn_counter .. ".sock"
  return M.state.sock_path
end

-- ---- window management ------------------------------------------------

local function buf_valid()
  return M.state.buf ~= nil and vim.api.nvim_buf_is_valid(M.state.buf)
end

local function win_valid()
  if M.state.swin then
    return M.state.swin:valid()
  end
  return M.state.win ~= nil and vim.api.nvim_win_is_valid(M.state.win)
end

function M.is_visible()
  return win_valid()
end

--- The snacks module when the snacks integration is enabled (default)
--- and snacks.nvim is installed; nil otherwise (raw float/split fallback).
---@return table|nil
local function snacks_mod()
  local cfg = M.state.cfg
  if cfg and cfg.snacks == false then
    return nil
  end
  local ok, snacks = pcall(require, "snacks")
  if ok and type(snacks.win) == "function" then
    return snacks
  end
  return nil
end

local function float_config()
  local cfg = M.state.cfg
  local f = cfg.float or {}
  -- width/height are fractions of the editor; 1 (with border = "none")
  -- gives a full-screen float like snacks.lazygit (width = 0, height = 0).
  local width = math.min(math.floor(vim.o.columns * (f.width or 0.85)), vim.o.columns)
  local height = math.min(math.floor(vim.o.lines * (f.height or 0.85)), vim.o.lines)
  return {
    relative = "editor",
    width = math.max(width, 20),
    height = math.max(height, 5),
    -- clamp to the editor so full-screen floats never go off-screen
    -- (nvim_open_win rejects negative row/col for relative = "editor")
    col = math.max(math.floor((vim.o.columns - width) / 2), 0),
    row = math.max(math.floor((vim.o.lines - height) / 2) - 1, 0),
    border = f.border or "rounded",
    title = f.title or " pi ",
    title_pos = "center",
    style = "minimal",
  }
end

--- Open a snacks.win for buf at the configured position.
--- cfg.float / cfg.split_size fractions map onto snacks dimensions, where
--- 0 means full size (like snacks.lazygit), so float width/height = 1
--- become a full-screen float. cfg.snacks (a table) is merged last as
--- snacks.win.Config overrides.
---@param buf integer
---@param enter boolean
---@return integer win
local function open_win_snacks(buf, enter)
  local cfg = M.state.cfg
  local pos = cfg.position or "float"
  local opts ---@type table
  if pos == "float" then
    local f = cfg.float or {}
    local w = f.width or 0.85
    local h = f.height or 0.85
    opts = {
      position = "float",
      width = w >= 1 and 0 or w, -- snacks: 0 = full width
      height = h >= 1 and 0 or h, -- snacks: 0 = full height
      border = f.border or "rounded",
      title = f.title or " pi ",
    }
  else
    local size = cfg.split_size or 0.35
    opts = {
      position = pos, -- "left" | "right" | "bottom"
      width = pos ~= "bottom" and size or nil,
      height = pos == "bottom" and size or nil,
    }
  end
  opts.buf = buf
  opts.enter = enter
  if type(cfg.snacks) == "table" then
    opts = vim.tbl_deep_extend("force", opts, cfg.snacks)
  end
  local swin = snacks_mod().win(opts)
  M.state.swin = swin
  M.state.win = swin.win
  return swin.win
end

--- Open a window for buf at the configured position.
---@param buf integer
---@param enter boolean
---@return integer win
local function open_win(buf, enter)
  local cfg = M.state.cfg
  local pos = cfg.position or "float"
  if snacks_mod() then
    return open_win_snacks(buf, enter)
  end
  if pos == "float" then
    local win = vim.api.nvim_open_win(buf, enter, float_config())
    vim.wo[win].winhighlight = "NormalFloat:Normal"
    return win
  end

  local prev = vim.api.nvim_get_current_win()
  local size = math.floor(
    (pos == "bottom" and vim.o.lines or vim.o.columns) * (cfg.split_size or 0.35)
  )
  if pos == "left" then
    vim.cmd("topleft vsplit")
  elseif pos == "right" then
    vim.cmd("botright vsplit")
  else -- bottom
    vim.cmd("botright split")
  end
  local win = vim.api.nvim_get_current_win()
  vim.api.nvim_win_set_buf(win, buf)
  if pos == "bottom" then
    vim.api.nvim_win_set_height(win, math.max(size, 3))
  else
    vim.api.nvim_win_set_width(win, math.max(size, 20))
  end
  if not enter then
    vim.api.nvim_set_current_win(prev)
  end
  return win
end

--- Hide the pi terminal window; the buffer and job stay alive.
function M.hide()
  if M.state.swin then
    -- closes the window but keeps the terminal buffer (buf = false)
    M.state.swin:hide()
    M.state.win = nil
    return
  end
  if win_valid() then
    vim.api.nvim_win_close(M.state.win, false)
  end
  M.state.win = nil
end

-- ---- spawn / stop ------------------------------------------------------

--- Build the pi command line.
---@param cont boolean  pass --continue
---@return string[]
local function build_cmd(cont)
  local cfg = M.state.cfg
  local cmd = { cfg.cmd or "pi", "--extension", M.extension_path() }
  if cont then
    table.insert(cmd, "--continue")
  end
  vim.list_extend(cmd, cfg.pi_args or {})
  return cmd
end

--- Spawn the pi process in a fresh terminal buffer and show it.
--- No-op if pi is already running (call stop() / new_session() to restart).
---@param opts {continue?:boolean, focus?:boolean}|nil
---@return boolean ok
function M.spawn(opts)
  opts = opts or {}
  local cfg = M.state.cfg
  if M.state.alive then
    M.show({ focus = opts.focus })
    return true
  end

  local exe = (cfg.cmd or "pi")
  if vim.fn.executable(exe) ~= 1 then
    utils.error("pi executable not found: " .. exe .. " (install pi or set cmd)")
    return false
  end

  -- fresh terminal buffer; drop any stale snacks window of a previous job
  if M.state.swin then
    pcall(function()
      M.state.swin:destroy()
    end)
    M.state.swin = nil
  end
  M.state.win = nil
  if buf_valid() then
    pcall(vim.api.nvim_buf_delete, M.state.buf, { force = true })
  end
  local buf = vim.api.nvim_create_buf(false, true)
  M.state.buf = buf

  -- the window must exist for the terminal to size itself correctly
  local prev = vim.api.nvim_get_current_win()
  local win = open_win(buf, true)
  M.state.win = win

  local cwd = (cfg.cwd and cfg.cwd()) or utils.root_dir()
  local cont = opts.continue == true
  M.state.continue = cont
  local sock = fresh_socket_path()
  -- remove a stale socket file (e.g. from a crashed run that reused the path)
  pcall(vim.uv.fs_unlink, sock)

  local job = vim.fn.termopen(build_cmd(cont), {
    cwd = cwd,
    -- PI_NVIM_SOCK last: the bridge socket must not be overridable via cfg.env
    env = vim.tbl_extend("force", cfg.env or {}, { PI_NVIM_SOCK = sock }),
    on_exit = function(job_id, code)
      -- ignore exits of jobs that have already been replaced (restart/new)
      if job_id ~= M.state.job then
        return
      end
      M.state.alive = false
      M.state.job = nil
      if M.state.on_exit_cb then
        vim.schedule(M.state.on_exit_cb)
      end
      vim.schedule(function()
        utils.info("pi exited (code " .. tostring(code) .. "). :PiToggle or <leader>an to start again.")
      end)
    end,
  })
  if job <= 0 then
    utils.error("failed to start pi (job id " .. tostring(job) .. ")")
    M.hide()
    return false
  end
  M.state.job = job
  M.state.alive = true

  vim.bo[buf].buflisted = false
  vim.bo[buf].bufhidden = "hide"

  if M.state.on_spawn then
    M.state.on_spawn()
  end

  if opts.focus == false then
    -- restore whatever the user was looking at
    if vim.api.nvim_win_is_valid(prev) then
      vim.api.nvim_set_current_win(prev)
    end
  elseif cfg.start_in_insert ~= false then
    vim.cmd("startinsert")
  end
  return true
end

--- Stop the pi job (SIGTERM) and mark the session dead.
function M.stop()
  if M.state.job then
    pcall(vim.fn.jobstop, M.state.job)
  end
  M.state.job = nil
  M.state.alive = false
end

--- Kill the current session (if any) and start a brand-new one.
---@param opts {continue?:boolean, focus?:boolean}|nil
function M.restart(opts)
  opts = opts or {}
  M.stop()
  M.spawn({ continue = opts.continue == true, focus = opts.focus })
end

-- ---- show / toggle -----------------------------------------------------

--- Show the pi terminal, spawning it on first use.
---@param opts {focus?:boolean, continue?:boolean}|nil
function M.show(opts)
  opts = opts or {}
  if not M.state.alive or not buf_valid() then
    M.spawn({ continue = opts.continue == true, focus = opts.focus })
    return
  end
  if M.state.swin then
    if not M.state.swin:valid() then
      M.state.swin:show()
      M.state.win = M.state.swin.win
    end
    if opts.focus and win_valid() then
      vim.api.nvim_set_current_win(M.state.win)
    end
  elseif not win_valid() then
    M.state.win = open_win(M.state.buf, opts.focus == true)
  elseif opts.focus then
    vim.api.nvim_set_current_win(M.state.win)
  end
  if opts.focus and M.state.cfg.start_in_insert ~= false then
    vim.cmd("startinsert")
  end
end

--- Toggle visibility. Spawns pi (new session) on first use.
function M.toggle()
  if M.is_visible() then
    M.hide()
  else
    M.show({ focus = true })
  end
end

return M
