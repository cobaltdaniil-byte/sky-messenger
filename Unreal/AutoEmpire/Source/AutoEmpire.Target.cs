using UnrealBuildTool;
using System.Collections.Generic;

public class AutoEmpireTarget : TargetRules
{
    public AutoEmpireTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.V5;
        ExtraModuleNames.Add("AutoEmpire");
    }
}
