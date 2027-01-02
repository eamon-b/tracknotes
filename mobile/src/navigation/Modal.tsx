/**
 * React Native's Modal, for every sheet and dialog: the same, but with a
 * readable clock on Android while it is open. Android gives a modal the status
 * bar style of the screen under it, and over the scrim that is wrong in the dark
 * theme: the header's dark icons, on a light green now dimmed to half. White
 * reads over a dimmed header in both themes.
 *
 * iOS keeps the style the screen had, so nothing is set there.
 */

import { Modal as NativeModal, Platform, type ModalProps } from 'react-native';
import { StatusBar } from 'expo-status-bar';

export function Modal({ children, ...props }: ModalProps) {
  return (
    <NativeModal {...props}>
      {/* Mounted only while the modal shows; closing it restores the screen's. */}
      {Platform.OS === 'android' && <StatusBar style="light" />}
      {children}
    </NativeModal>
  );
}
