extends VehicleBody3D

@export var max_steer := 0.45
@export var engine_power := 2800.0
@export var brake_power := 45.0

var _camera: Camera3D
var _touch_steer := 0.0
var _touch_throttle := 0.0
var _touch_brake := false

func _ready() -> void:
	mass = 1150.0
	center_of_mass_mode = RigidBody3D.CENTER_OF_MASS_MODE_CUSTOM
	center_of_mass = Vector3(0.0, 0.35, 0.0)

	var size := _get_car_size()
	_create_body_collider(size)
	_create_wheels(size)
	_create_follow_camera()
	_create_touch_controls()

func _get_car_size() -> Vector3:
	for node in find_children("*", "MeshInstance3D", true, false):
		var mi := node as MeshInstance3D
		if mi and mi.mesh:
			return mi.mesh.get_aabb().size * mi.scale
	return Vector3(1.70, 1.40, 4.35)

func _create_body_collider(size: Vector3) -> void:
	var col := CollisionShape3D.new()
	var box := BoxShape3D.new()
	box.size = Vector3(size.x * 0.95, size.y * 0.62, size.z * 0.96)
	col.shape = box
	col.position = Vector3(0.0, size.y * 0.58, 0.0)
	add_child(col)

func _create_wheels(size: Vector3) -> void:
	var half_w := size.x * 0.43
	var front_z := size.z * 0.30
	var rear_z := -size.z * 0.27
	var wheel_y := 0.32

	var wheel_defs := [
		["Wheel_FL", Vector3(half_w, wheel_y, front_z), true],
		["Wheel_FR", Vector3(-half_w, wheel_y, front_z), true],
		["Wheel_RL", Vector3(half_w, wheel_y, rear_z), false],
		["Wheel_RR", Vector3(-half_w, wheel_y, rear_z), false],
	]

	for def in wheel_defs:
		var w := VehicleWheel3D.new()
		w.name = def[0]
		w.position = def[1]
		w.use_as_steering = def[2]
		w.use_as_traction = def[2]
		w.wheel_radius = 0.31
		w.wheel_rest_length = 0.12
		w.suspension_travel = 0.15
		w.suspension_stiffness = 38.0
		w.damping_compression = 0.85
		w.damping_relaxation = 0.9
		w.wheel_friction_slip = 2.6
		add_child(w)

func _create_follow_camera() -> void:
	_camera = Camera3D.new()
	_camera.fov = 68.0
	_camera.far = 350.0
	_camera.current = true
	get_parent().call_deferred("add_child", _camera)

func _create_touch_controls() -> void:
	var canvas := CanvasLayer.new()
	get_parent().call_deferred("add_child", canvas)

	var root := Control.new()
	root.set_anchors_preset(Control.PRESET_FULL_RECT)
	root.mouse_filter = Control.MOUSE_FILTER_IGNORE
	canvas.add_child(root)

	_make_btn(root, "<", Vector2(40, -150), Vector2(120, 110),
		func(): _touch_steer = 1.0, func(): if _touch_steer > 0: _touch_steer = 0.0)
	_make_btn(root, ">", Vector2(180, -150), Vector2(120, 110),
		func(): _touch_steer = -1.0, func(): if _touch_steer < 0: _touch_steer = 0.0)

	_make_btn(root, "ГАЗ", Vector2(-160, -270), Vector2(120, 110),
		func(): _touch_throttle = 1.0, func(): if _touch_throttle > 0: _touch_throttle = 0.0)
	_make_btn(root, "ТОРМОЗ", Vector2(-300, -150), Vector2(120, 110),
		func(): _touch_brake = true, func(): _touch_brake = false)
	_make_btn(root, "НАЗАД", Vector2(-160, -150), Vector2(120, 110),
		func(): _touch_throttle = -0.6, func(): if _touch_throttle < 0: _touch_throttle = 0.0)

func _make_btn(parent: Control, label: String, offset: Vector2, sz: Vector2, on_down: Callable, on_up: Callable) -> void:
	var btn := Button.new()
	btn.text = label
	btn.custom_minimum_size = sz
	btn.focus_mode = Control.FOCUS_NONE
	if offset.x < 0:
		btn.anchor_left = 1.0
		btn.anchor_right = 1.0
	if offset.y < 0:
		btn.anchor_top = 1.0
		btn.anchor_bottom = 1.0
	btn.position = offset
	btn.size = sz
	btn.button_down.connect(on_down)
	btn.button_up.connect(on_up)
	parent.add_child(btn)

func _physics_process(delta: float) -> void:
	var throttle := Input.get_axis("ui_down", "ui_up") + _touch_throttle
	var steer_input := Input.get_axis("ui_right", "ui_left") + _touch_steer
	var is_braking := Input.is_action_pressed("ui_accept") or _touch_brake

	steering = move_toward(steering, clampf(steer_input, -1.0, 1.0) * max_steer, delta * 2.8)
	engine_force = clampf(throttle, -1.0, 1.0) * engine_power
	brake = brake_power if is_braking else 0.0

	if is_instance_valid(_camera):
		var target_pos := global_position - global_transform.basis.z * 5.8 + Vector3(0.0, 2.2, 0.0)
		_camera.global_position = _camera.global_position.lerp(target_pos, delta * 8.0)
		_camera.look_at(global_position + Vector3(0.0, 1.1, 0.0), Vector3.UP)
