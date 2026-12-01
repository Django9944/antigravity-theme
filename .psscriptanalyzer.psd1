@{
    # Enforce Error and Warning severities across install.ps1; document every
    # intentionally excluded rule explicitly below.
    Severity = @('Error', 'Warning')
    ExcludeRules = @(
        # Interactive CLI installer uses Write-Host deliberately for colored status output
        # without polluting PowerShell function return pipelines.
        'PSAvoidUsingWriteHost',
        # Script-internal helper functions do not expose -WhatIf/-Confirm switches.
        'PSUseShouldProcessForStateChangingFunctions',
        # Internal helper names reflect plural domain collections and are covered by existing tests.
        'PSUseSingularNouns'
    )
}
