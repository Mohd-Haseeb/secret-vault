import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { configure, render } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '../../src/theming';

// Screen suites run in parallel with the rest of the suite; give async queries headroom.
configure({ asyncUtilTimeout: 5000 });

const Stack = createNativeStackNavigator<any>();

const initialMetrics = {
  frame: { x: 0, y: 0, width: 400, height: 800 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

/** Renders `Screen` as the only route of a real native stack, with theme and safe area providers. */
export function renderScreen(Screen: React.ComponentType<any>, params?: object, name = 'Screen') {
  const navigate = jest.fn();
  const Wrapped = (props: any) => <Screen {...props} />;
  const utils = render(
    <SafeAreaProvider initialMetrics={initialMetrics}>
      <ThemeProvider>
        <NavigationContainer>
          <Stack.Navigator screenOptions={{ headerShown: false }}>
            <Stack.Screen name={name} component={Wrapped} initialParams={params} />
          </Stack.Navigator>
        </NavigationContainer>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
  return { ...utils, navigate };
}
