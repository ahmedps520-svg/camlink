import { useEffect } from 'react';
import { useRoute } from './app/router';
import { CameraScreen } from './screens/camera/CameraScreen';
import { Home } from './screens/Home';
import { MonitorScreen } from './screens/monitor/MonitorScreen';

export function App() {
  const route = useRoute();

  useEffect(() => {
    // Safari's page-level pinch zoom would fight the monitor's own pinch-to-zoom.
    const block = (event: Event) => event.preventDefault();
    document.addEventListener('gesturestart', block);
    document.addEventListener('gesturechange', block);
    return () => {
      document.removeEventListener('gesturestart', block);
      document.removeEventListener('gesturechange', block);
    };
  }, []);

  if (route.path === '/monitor') return <MonitorScreen />;
  if (route.path === '/camera') return <CameraScreen />;
  return <Home />;
}
