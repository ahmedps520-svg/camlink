import type { CameraCapsMessage, CameraCommand } from '../rtc/protocol';
import type { CameraController, CameraState, CaptureMode } from './controller';
import type { ModePriority } from './preferences';

/**
 * Which half of a format the user just chose. Changing only the frame rate
 * means the rate matters and the size may give way; anything else keeps the size.
 */
export function modePriority(current: CaptureMode, next: CaptureMode): ModePriority {
  return current.width === next.width && current.height === next.height && current.fps !== next.fps ? 'fps' : 'resolution';
}

/** Applies a camera command to a local controller. Stream-level commands are left to the caller. */
export async function runLocalCameraCommand(controller: CameraController, command: CameraCommand): Promise<boolean> {
  switch (command.name) {
    case 'setMode': {
      const mode = { width: command.width, height: command.height, fps: command.fps };
      await controller.setMode(mode, modePriority(controller.store.get().requested, mode));
      return true;
    }
    case 'selectDevice':
      await controller.selectDevice(command.deviceId);
      return true;
    case 'flip':
      await controller.flip();
      return true;
    case 'setControl':
      controller.setControl(command.key, command.value);
      return true;
    default:
      return false;
  }
}

/** The camera half of a capabilities description, built from local state. */
export function localCameraCaps(cam: CameraState): Pick<
  CameraCapsMessage,
  'devices' | 'deviceId' | 'resolutions' | 'frameRates' | 'requested' | 'controls' | 'unavailable'
> {
  return {
    devices: cam.devices,
    deviceId: cam.deviceId,
    resolutions: cam.resolutions,
    frameRates: cam.frameRates,
    requested: { w: cam.requested.width, h: cam.requested.height, fps: cam.requested.fps },
    controls: cam.controls,
    unavailable: cam.unavailableControls,
  };
}
