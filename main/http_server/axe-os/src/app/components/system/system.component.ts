import { Component, OnInit, OnDestroy } from '@angular/core';
import { Observable, Subject, combineLatest, shareReplay, first, takeUntil, map } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { ToastrService } from 'ngx-toastr';
import { SystemApiService } from 'src/app/services/system.service';
import { LiveDataService } from 'src/app/services/live-data.service';
import { LoadingService } from 'src/app/services/loading.service';
import { DateAgoPipe } from 'src/app/pipes/date-ago.pipe';
import { ByteSuffixPipe } from 'src/app/pipes/byte-suffix.pipe';
import { SystemInfo as ISystemInfo, SystemAsic as ISystemASIC, GenericResponse, } from 'src/app/generated/models';

type TableRow = {
  label: string;
  value: string;
  class?: string;
  valueClass?: string;
  isSensitiveData?: boolean;
  tooltip?: string;
}

type CombinedData = {
  info: ISystemInfo,
  asic: ISystemASIC
};

@Component({
  selector: 'app-system',
  templateUrl: './system.component.html',
})
export class SystemComponent implements OnInit, OnDestroy {
  public info$: Observable<ISystemInfo>;
  public asic$: Observable<ISystemASIC>;
  public combinedData$: Observable<CombinedData>;
  public isConnected$: Observable<boolean>;
  public isClearingCoredump = false;
  public coredumpCleared = false;

  private destroy$ = new Subject<void>();

  constructor(
    private systemService: SystemApiService,
    private liveDataService: LiveDataService,
    private loadingService: LoadingService,
    private toastr: ToastrService,
  ) {
    this.info$ = this.liveDataService.info$;
    this.isConnected$ = this.liveDataService.connected$;
    
    this.asic$ = this.systemService.getAsicSettings().pipe(
      shareReplay({ refCount: true, bufferSize: 1 })
    );

    this.combinedData$ = combineLatest([this.info$, this.asic$]).pipe(
      map(([info, asic]) => ({ info, asic }))
    );
  }

  ngOnInit() {
    this.combinedData$
      .pipe(first(), this.loadingService.lockUIUntilComplete(), takeUntil(this.destroy$))
      .subscribe();
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  getWifiRssiColor(rssi: number): string {
    if (rssi > -50) return 'text-green-500';
    if (rssi <= -50 && rssi > -60) return 'text-blue-500';
    if (rssi <= -60 && rssi > -70) return 'text-orange-500';

    return 'text-red-500';
  }

  getWifiRssiTooltip(rssi: number): string {
    if (rssi > -50) return 'Excellent';
    if (rssi <= -50 && rssi > -60) return 'Good';
    if (rssi <= -60 && rssi > -70) return 'Fair';

    return 'Weak';
  }

  formatDvfsProfile(profile?: number): string {
    switch (profile) {
      case 1: return 'Efficiency';
      case 2: return 'Balanced';
      case 3: return 'Performance';
      case 4: return 'Adaptive';
      default: return 'Manual';
    }
  }

  formatAdaptiveSafePoint(info: ISystemInfo): string {
    if ((info.adaptiveBestFreq ?? 0) > 0 && (info.adaptiveBestVcore ?? 0) > 0) {
      return `${info.adaptiveBestFreq} MHz @ ${info.adaptiveBestVcore} mV`;
    }
    return 'Learning...';
  }

  getSystemRows(data: CombinedData): TableRow[] {
    return [
      { label: 'Device Model', value: data.asic.deviceModel || 'Other', valueClass: 'text-' + data.asic.swarmColor + '-500' },
      { label: 'Board Version', value: data.info.boardVersion },
      { label: 'ASIC Type', value: (data.asic.asicCount > 1 ? data.asic.asicCount + 'x ' : ' ') + data.asic.ASICModel, class: 'pb-3' },
      { label: 'Uptime', value: DateAgoPipe.transform(data.info.uptimeSeconds) },
      { label: 'Reset Reason', value: data.info.resetReason },
      this.getStoredCoredumpRow(data.info),
      { label: 'DVFS Profile', value: this.formatDvfsProfile(data.info.dvfsProfile) },
      ...(data.info.dvfsProfile === 4 || ((data.info.adaptiveBestFreq ?? 0) > 0 && (data.info.adaptiveBestVcore ?? 0) > 0)
        ? [{ label: 'Adaptive Safe Point', value: this.formatAdaptiveSafePoint(data.info) }]
        : []),
      { label: 'Pre-Watchdog Recoveries', value: String(data.info.preWatchdogRecoveries ?? 0) },
      { label: 'ASIC Watchdog Resets', value: String(data.info.watchdogResets ?? 0) },
      { label: 'PMBus CML Recoveries', value: String(data.info.cmlErrorCount ?? 0), class: 'pb-3' },
      { label: 'Wi-Fi SSID', value: data.info.ssid, isSensitiveData: true },
      { label: 'Wi-Fi Status', value: data.info.wifiStatus },
      { label: 'Wi-Fi RSSI', value: data.info.wifiRSSI + ' dBm', valueClass: this.getWifiRssiColor(data.info.wifiRSSI), tooltip: this.getWifiRssiTooltip(data.info.wifiRSSI) },
      { label: 'Wi-Fi IPv4', value: data.info.ipv4},
      { label: 'Wi-Fi IPv6', value: data.info.ipv6, class: 'pb-3', isSensitiveData: true},
      { label: 'MAC Address', value: data.info.macAddr, class: 'pb-3', isSensitiveData: true },
      { label: 'CPU Usage', value: data.info.cpuUsage.toFixed(1) + '%'},
      { label: 'Free Heap Memory', value: ByteSuffixPipe.transform(data.info.freeHeap)},
      { label: '• Internal', value: ByteSuffixPipe.transform(data.info.freeHeapInternal)},
      { label: '• Spiram', value: ByteSuffixPipe.transform(data.info.freeHeapSpiram) },
      { label: '• Min Free (All Time)', value: ByteSuffixPipe.transform(data.info.minFreeHeap)},
      { label: '• Max Alloc Block', value: ByteSuffixPipe.transform(data.info.maxAllocHeap), class: 'pb-3' },
      { label: 'Firmware Version', value: data.info.version },
      { label: 'AxeOS Version', value: data.info.axeOSVersion },
      { label: 'ESP-IDF Version', value: data.info.idfVersion },
    ];
  }

  private getStoredCoredumpRow(info: ISystemInfo): TableRow {
    const hasCoredump = !!info.coredumpPresent && !this.coredumpCleared;
    if (hasCoredump) {
      const summary = info.coredumpSummary?.trim();
      return {
        label: 'Stored Coredump',
        value: summary || 'Present (see boot log)',
        valueClass: 'text-orange-500',
        tooltip: summary || 'Flash coredump image detected on boot',
      };
    }
    return {
      label: 'Stored Coredump',
      value: 'None',
      valueClass: 'text-green-500',
      tooltip: 'No valid coredump stored in flash',
    };
  }

  identifyDevice(): void {
    this.systemService.identify()
      .pipe(this.loadingService.lockUIUntilComplete())
      .subscribe({
        next: (result) => {
          this.toastr.success((result as GenericResponse).message);
        },
        error: (err: HttpErrorResponse) => {
          this.toastr.error(`Could not identify device. ${err.message}`);
        }
      });
  }

  clearCoredump(): void {
    this.isClearingCoredump = true;
    this.systemService.clearCoredump()
      .pipe(this.loadingService.lockUIUntilComplete())
      .subscribe({
        next: (result) => {
          this.isClearingCoredump = false;
          if (result?.cleared !== false) {
            this.coredumpCleared = true;
          }
          this.toastr.success(result?.message || 'Stored coredump cleared');
        },
        error: (err: HttpErrorResponse) => {
          this.isClearingCoredump = false;
          this.toastr.error(`Could not clear coredump. ${err.message}`);
        }
      });
  }
}
