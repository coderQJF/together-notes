# JNA looks up the native entry points and the @FieldOrder structure fields
# by name. Keep this plugin's bridge only, leaving other app classes optimizable.
-keepattributes RuntimeVisibleAnnotations
-keep interface uts.sdk.modules.togetherNativeGba.MgbaLibretro { *; }
-keep interface uts.sdk.modules.togetherNativeGba.Retro*Callback { *; }
-keep class uts.sdk.modules.togetherNativeGba.Retro* extends com.sun.jna.Structure { *; }
-keep class com.sun.jna.Native { *; }
-keep class com.sun.jna.** { native <methods>; }
