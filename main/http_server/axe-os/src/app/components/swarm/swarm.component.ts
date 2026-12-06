import { HttpClient, HttpErrorResponse, HttpEventType } from '@angular/common/http';
import { Component, OnDestroy, OnInit, ViewChild, HostListener } from '@angular/core';
import { AbstractControl, FormBuilder, FormGroup, Validators, FormControl, ValidationErrors } from '@angular/forms';
import { ToastrService } from 'ngx-toastr';
import { forkJoin, catchError, from, map, mergeMap, of, take, timeout, toArray, Observable, Subscription, lastValueFrom } from 'rxjs';
import { LocalStorageService } from 'src/app/local-storage.service';
import { LayoutService } from "../../layout/service/app.layout.service";
import { SystemApiService } from 'src/app/services/system.service';
import { SystemInfo as ISystemInfo } from 'src/app/generated/models';
import { ModalComponent } from '../modal/modal.component';

const SWARM_DATA = 'SWARM_DATA';
const SWARM_VERSION = 'SWARM_VERSION';
const SWARM_REFRESH_TIME = 'SWARM_REFRESH_TIME';
const SWARM_SORTING = 'SWARM_SORTING';
const SWARM_GRID_VIEW = 'SWARM_GRID_VIEW';

function addressValidator(control: AbstractControl): ValidationErrors | null {
  const value = control.value;
  if (!value) return null;
  const parts = value.split('.');
  switch (parts.length) {
    case 1: // Bare hostname (e.g. "bitaxe")
      return /^[a-zA-Z0-9-]+$/.test(parts[0]) ? null : { invalidAddress: true };
    case 2: // mDNS hostname (e.g. "bitaxe.local")
      if (parts[1].toLowerCase() === 'local' && /^[a-zA-Z0-9-]+$/.test(parts[0])) return null;
      break;
    case 4: // IP Address (e.g. "192.168.1.1")
      if (parts.every((part: string) => /^\d+$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) return null;
      break;
  }
  return { invalidAddress: true };
}

type SwarmDevice = { 
  address: string; 
  ASICModel: string; 
  deviceModel: string; 
  swarmColor: string; 
  asicCount: number; 
  displayName?: string; 
  connectionAddress?: string; 
  [key: string]: any 
};

export type WorkerSuffixMode = 'auto_hostname' | 'preserve_suffix';

export interface FleetSyncGroups {
  pool: boolean;
  dvfs: boolean;
  fan: boolean;
}

export interface FleetSyncItemStatus {
  device: SwarmDevice;
  label: string;
  address: string;
  selected: boolean;
  status: 'pending' | 'syncing' | 'restarting' | 'done' | 'error';
  message: string;
}

export interface FleetOtaItemStatus {
  device: SwarmDevice;
  label: string;
  address: string;
  isLocal: boolean;
  selected: boolean;
  status: 'pending' | 'uploading_www' | 'uploading_fw' | 'done' | 'rebooting' | 'error';
  progress: number;
  message: string;
}

@Component({
  selector: 'app-swarm',
  templateUrl: './swarm.component.html',
  styleUrls: ['./swarm.component.scss']
})
export class SwarmComponent implements OnInit, OnDestroy {

  @ViewChild(ModalComponent) modalComponent!: ModalComponent;

  public swarm: any[] = [];

  public selectedAxeOs: any = null;

  public form: FormGroup;

  public scanning = false;

  public refreshIntervalRef!: number;
  public refreshIntervalTime = 30;
  public refreshTimeSet = 30;

  public totals: { hashRate: number; power: number; bestDiff: number; efficiency: number } = {
    hashRate: 0,
    power: 0,
    bestDiff: 0,
    efficiency: 0,
  };

  public isRefreshing = false;

  public refreshIntervalControl: FormControl;

  public gridView: boolean;
  public selectedSort: { sortField: string; sortDirection: 'asc' | 'desc' };

  public staticMenuDesktopInactive: boolean;
  private staticMenuDesktopSubscription!: Subscription;

  public filterText = '';

  public currentDeviceIp: string | null = null;
  private currentDeviceVersion: string | null = null;

  // Fleet Sync Settings state
  public syncDialogVisible = false;
  public isSyncingFleet = false;
  public syncSourceInfo: any = null;
  public syncLoadingSource = false;
  public syncGroups: FleetSyncGroups = { pool: true, dvfs: false, fan: false };
  public syncWorkerSuffixMode: WorkerSuffixMode = 'auto_hostname';
  public syncStratumPassword = '';
  public syncFallbackStratumPassword = '';
  public syncRestartAfterSave = false;
  public syncTargets: FleetSyncItemStatus[] = [];

  // Fleet OTA Update state
  public otaDialogVisible = false;
  public isRunningFleetOta = false;
  public otaWwwFile: File | null = null;
  public otaFirmwareFile: File | null = null;
  public otaTargets: FleetOtaItemStatus[] = [];

  @HostListener('document:keydown.esc', ['$event'])
  onEscKey() {
    if (this.filterText) {
      this.filterText = '';
    }
  }

  constructor(
    private fb: FormBuilder,
    private toastr: ToastrService,
    private localStorageService: LocalStorageService,
    public layoutService: LayoutService,
    private systemService: SystemApiService,
    private httpClient: HttpClient
  ) {

    this.form = this.fb.group({
      manualAddAddress: [null, [Validators.required, addressValidator]]
    });

    this.gridView = this.localStorageService.getBool(SWARM_GRID_VIEW);

    const storedRefreshTime = this.localStorageService.getNumber(SWARM_REFRESH_TIME) ?? 30;
    this.refreshIntervalTime = storedRefreshTime;
    this.refreshTimeSet = storedRefreshTime;
    this.refreshIntervalControl = new FormControl(storedRefreshTime);

    this.refreshIntervalControl.valueChanges.subscribe(value => {
      this.refreshIntervalTime = value;
      this.refreshTimeSet = value;
      this.localStorageService.setNumber(SWARM_REFRESH_TIME, value);
    });


    this.selectedSort = this.localStorageService.getObject(SWARM_SORTING) ?? {
      sortField: 'address',
      sortDirection: 'asc'
    };

    this.staticMenuDesktopInactive = this.layoutService.state.staticMenuDesktopInactive;
  }

  ngOnInit(): void {
    this.staticMenuDesktopSubscription = this.layoutService.getStaticMenuDesktopInactive$()
      .subscribe(inactive => {
        this.staticMenuDesktopInactive = inactive;
      });

    this.refreshIntervalRef = window.setInterval(() => {
      if (!this.scanning && !this.isRefreshing && this.swarm.length) {
        this.refreshIntervalTime--;
        if (this.refreshIntervalTime <= 0) {
          this.refreshList(false);
        }
      }
    }, 1000);

    this.httpClient.get(`http://${window.location.hostname}/api/system/info`).subscribe({
      next: (response: any) => {
        this.currentDeviceIp = response.ipv4;
        this.currentDeviceVersion = response.version;
        this.initSwarm(response.version);
      },
      error: () => {
        this.currentDeviceIp = null;
        this.currentDeviceVersion = null;
        this.initSwarm(null);
      }
    });
  }

  private initSwarm(firmwareVersion: string | null) {
    const swarmData = this.localStorageService.getObject(SWARM_DATA);
    const storedVersion = this.localStorageService.getItem(SWARM_VERSION);

    const versionMatch = firmwareVersion && storedVersion === firmwareVersion;

    if (swarmData == null || !versionMatch) {
      if (swarmData != null && !versionMatch) {
        this.localStorageService.removeItem(SWARM_DATA);
      }
      if (!firmwareVersion) {
        this.localStorageService.removeItem(SWARM_VERSION);
      }
      this.scanNetwork();
    } else {
      this.swarm = swarmData;
      this.refreshList(true);
    }
  }

  ngOnDestroy(): void {
    this.staticMenuDesktopSubscription.unsubscribe();
    window.clearInterval(this.refreshIntervalRef);
    this.form.reset();
  }

  private saveSwarmData() {
    this.localStorageService.setObject(SWARM_DATA, this.swarm);
    if (this.currentDeviceVersion) {
      this.localStorageService.setItem(SWARM_VERSION, this.currentDeviceVersion);
    }
  }

  private ipToInt(ip: string): number {
    return ip.split('.').reduce((acc, octet) => (acc << 8) + parseInt(octet, 10), 0) >>> 0;
  }

private isIpAddress(value: string): boolean {
    const ipRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    return ipRegex.test(value);
  }

  // Utility method to get the display name for a device
  public getDeviceDisplayName(device: SwarmDevice): string {
    return device.displayName || device.address;
  }

  // Utility method to get the link URL for a device
  // Follows the current device's access method (IP, hostname.local, or bare hostname)
  public getDeviceLink(device: SwarmDevice): string {
    const currentHost = window.location.hostname;
    const isIP = this.isIpAddress(currentHost);
    if (isIP) {
      // Accessing via IP — link to device IP
      return device['ipv4'] || device.connectionAddress || device.address || '';
    }
    if (currentHost.endsWith('.local')) {
      // Accessing via mDNS — link to device's .local hostname
      return device['fullHostname'] || device.connectionAddress || device.address || '';
    }
    // Accessing via bare hostname — link to device's bare hostname
    return device['hostname'] || device.connectionAddress || device.address || '';
  }

  private intToIp(int: number): string {
    return `${(int >>> 24) & 255}.${(int >>> 16) & 255}.${(int >>> 8) & 255}.${int & 255}`;
  }

  private calculateIpRange(ip: string, netmask: string): { start: number, end: number } {
    const ipInt = this.ipToInt(ip);
    const netmaskInt = this.ipToInt(netmask);
    const network = ipInt & netmaskInt;
    const broadcast = network | ~netmaskInt;
    return { start: network + 1, end: broadcast - 1 };
  }

  scanNetwork() {
    this.scanning = true;

    if (this.isIpAddress(window.location.hostname)) {
      // Direct IP access - scan the subnet
      const { start, end } = this.calculateIpRange(window.location.hostname, '255.255.255.0');
      const ips = Array.from({ length: end - start + 1 }, (_, i) => this.intToIp(start + i));
      this.performNetworkScan(ips);
    } else {
      // mDNS hostname - fetch server IP first, then scan its subnet
      this.httpClient.get(`http://${window.location.hostname}/api/system/info`)
        .subscribe({
          next: (response: any) => {
            const serverIp = response.ipv4;
            const { start, end } = this.calculateIpRange(serverIp, '255.255.255.0');
            const ips = Array.from({ length: end - start + 1 }, (_, i) => this.intToIp(start + i));
            this.performNetworkScan(ips);
          },
          error: () => {
            // Fallback: skip scanning if we can't get the IP
            this.scanning = false;
          }
        });
    }
  }

  private performNetworkScan(ips: string[]) {
    this.getAllDeviceInfo(ips, () => of(null)).subscribe({
      next: (result) => {
        // Filter out null items first
        const validResults = result.filter((item): item is SwarmDevice => item !== null);
        // Merge new results with existing swarm entries
        const existingAddresses = new Set([...this.swarm.map(item => item.address), ...this.swarm.map(item => item.connectionAddress)]);
        const newItems = validResults.filter(item => {
          const isDuplicate = existingAddresses.has(item['hostname']) || existingAddresses.has(item['ipv4']);
          return !isDuplicate;
        });
        this.swarm = [...this.swarm, ...newItems];
        this.sortSwarm();
        this.saveSwarmData();
        this.calculateTotals();
      },
      complete: () => {
        this.scanning = false;
        this.refreshIntervalTime = this.refreshTimeSet;
      }
    });
  }

  private getAllDeviceInfo(addresses: string[], errorHandler: (error: any, address: string) => Observable<SwarmDevice[] | null>, fetchAsic: boolean = true) {
    return from(addresses).pipe(
      mergeMap(address => forkJoin({
        info: this.httpClient.get(`http://${address}/api/system/info`).pipe(catchError(() => of(null))),
        asic: fetchAsic ? this.httpClient.get(`http://${address}/api/system/asic`).pipe(catchError(() => of({}))) : of({})
      }).pipe(
        map(({ info, asic }) => {
          if (info === null) {
            return null;
          }

          const existingDevice = this.swarm.find(device => device.connectionAddress === address);
          const result = {
            address: (info as any)['fullHostname'] || (info as any)['hostname'] || address,
            displayName: (info as any)['hostname'] ? (info as any)['hostname'].replace(/\.local$/i, '') : address,
            connectionAddress: address,
            ...(existingDevice ? existingDevice : {}),
            ...info,
            ...asic,
            ...this.numerizeDeviceBestDiffs(info as ISystemInfo)
          };
          return this.fallbackDeviceModel(result);
        }),
        timeout(5000),
        catchError(error => errorHandler(error, address))
      ),
        128
      ),
      toArray()
    ).pipe(take(1));
  }

  public add() {
    const address = this.form.value.manualAddAddress;

    forkJoin({
      info: this.httpClient.get<any>(`http://${address}/api/system/info`).pipe(catchError(error => {
        if (error.status === 401 || error.status === 0) {
          this.toastr.warning(`Potential swarm peer detected at ${address} - upgrade its firmware to be able to add it.`);
          return of({ _corsError: 401 });
        }
        throw error;
      })),
      asic: this.httpClient.get<any>(`http://${address}/api/system/asic`).pipe(catchError(() => of({})))
    }).subscribe(({ info, asic }) => {
      if ((info as any)._corsError === 401) {
        return; // Already showed warning
      }
      if (!info.ASICModel || !asic.ASICModel) {
        return;
      }

      if (this.swarm.some(item => item.connectionAddress === info['ipv4'])) {
        this.toastr.warning('Device already added to the swarm.', `Device at ${address}`);
        return;
      }

      const device = {
        address: info['fullHostname'] || info['hostname'] || address,
        displayName: info['hostname'] ? info['hostname'].replace(/\.local$/i, '') : address,
        connectionAddress: info['ipv4'] || address,
        ...asic,
        ...info,
        ...this.numerizeDeviceBestDiffs(info)
      };
      this.swarm.push(device);
      this.sortSwarm();
      this.saveSwarmData();
      this.calculateTotals();
    });
  }

  public edit(device: any) {
    this.selectedAxeOs = device;
    this.modalComponent.isVisible = true;
  }

  public postAction(device: any, action: string) {
    this.httpClient.post(`http://${device.connectionAddress}/api/system/${action}`, {}, { responseType: 'text' }).pipe(
      timeout(800),
      catchError(error => {
        if ((action === 'restart' || action === 'identify') && (error.status === 200 || error.status === 0 || error.name === 'HttpErrorResponse' || error.statusText === 'Unknown Error')) {
          if (action === 'restart') {
            return of('System will restart shortly');
          } else {
            return of('Identify signal sent - device should say "Hi!"');
          }
        }
        let errorMsg = `Failed to ${action} device at ${device.address}`;
        if (error.name === 'TimeoutError') {
          errorMsg = 'Request timed out';
        } else if (error.message) {
          errorMsg += `: ${error.message}`;
        }
        this.toastr.error(errorMsg, `Device at ${device.address}`);
        return of(null);
      })
    ).subscribe((res: any) => {
      if (res !== null) {
        this.toastr.success(res, `Device at ${device.address}`);
        this.refreshList(false);
      }
    });
  }

  public remove(device: any) {
    this.swarm = this.swarm.filter(axe => axe.address !== device.address);
    this.saveSwarmData();
    this.calculateTotals();
  }

  public refreshErrorHandler = (error: any, address: string) => {
    const errorMessage = error?.message || error?.statusText || error?.toString() || 'Unknown error';
    this.toastr.error(`Failed to get info: ${errorMessage}`, `Device at ${address}`);
    const existingDevice = this.swarm.find(axeOs => axeOs.connectionAddress === address);
    return of({
      ...existingDevice,
      address: existingDevice?.address || address,
      connectionAddress: address,
      ASICModel: existingDevice?.ASICModel || '',
      deviceModel: existingDevice?.deviceModel || 'Other',
      swarmColor: existingDevice?.swarmColor || 'gray',
      asicCount: existingDevice?.asicCount || 1,
      hashRate: 0,
      sharesAccepted: 0,
      power: 0,
      voltage: 0,
      temp: 0,
      bestDiff: 0,
      version: '',
      uptimeSeconds: 0,
      poolDifficulty: 0,
    });
  };

  public refreshList(fetchAsic: boolean = true) {
    if (this.scanning) {
      return;
    }

    this.refreshIntervalTime = this.refreshTimeSet;
    const addresses = this.swarm.filter(Boolean).map(axeOs => axeOs.connectionAddress);
    this.isRefreshing = true;

    this.getAllDeviceInfo(addresses, this.refreshErrorHandler, fetchAsic).subscribe({
      next: (result) => {
        this.swarm = result;
        this.sortSwarm();
        this.saveSwarmData();
        this.calculateTotals();
        this.isRefreshing = false;
      },
      complete: () => {
        this.isRefreshing = false;
      }
    });
  }

  sortBy(sortField: string, sortDirection?: 'asc' | 'desc' | undefined) {
    if (sortDirection) {
      this.selectedSort = { sortField, sortDirection };
    } else if (this.selectedSort.sortField === sortField) {
      this.selectedSort = { sortField, sortDirection: this.selectedSort.sortDirection === 'asc' ? 'desc' : 'asc' };
    } else {
      this.selectedSort = { sortField, sortDirection: 'asc' };
    }

    this.localStorageService.setObject(SWARM_SORTING, this.selectedSort);
    this.sortSwarm();
  }

  private sortSwarm() {
    if (this.selectedSort.sortField === 'efficiency') {
      this.swarm.forEach(axe => {
        if (axe) {
          axe.efficiency = this.getDeviceEfficiency(axe);
        }
      });
    }
    this.swarm.sort((a, b) => {
      let comparison = 0;
      const aVal = a[this.selectedSort.sortField];
      const bVal = b[this.selectedSort.sortField];
      const fieldType = typeof aVal;

      if (this.selectedSort.sortField === 'address') {
        const aValue = aVal || '';
        const bValue = bVal || '';
        const aIsIp = this.isIpAddress(aValue);
        const bIsIp = this.isIpAddress(bValue);

        if (aIsIp && bIsIp) {
          const aOctets = aValue.split('.').map(Number);
          const bOctets = bValue.split('.').map(Number);
          for (let i = 0; i < 4; i++) {
            if (aOctets[i] !== bOctets[i]) {
              comparison = aOctets[i] - bOctets[i];
              break;
            }
          }
        } else if (!aIsIp && !bIsIp) {
          comparison = aValue.localeCompare(bValue);
        } else {
          comparison = aIsIp ? -1 : 1;
        }
      } else if (fieldType === 'number') {
        comparison = (aVal || 0) - (bVal || 0);
      } else if (fieldType === 'string') {
        comparison = (aVal || '').localeCompare(bVal || '', undefined, { numeric: true });
      }
      return this.selectedSort.sortDirection === 'asc' ? comparison : -comparison;
    });
  }

  private calculateTotals() {
    this.swarm.forEach(axe => {
      if (axe) {
        axe.efficiency = this.getDeviceEfficiency(axe);
      }
    });
    this.totals.hashRate = this.swarm.reduce((sum, axe) => sum + (axe.hashRate || 0), 0);
    this.totals.power = this.swarm.reduce((sum, axe) => sum + (axe.power || 0), 0);
    this.totals.bestDiff = this.swarm.reduce((max, axe) => Math.max(max, axe.bestDiff || 0), 0);
    this.totals.efficiency = this.totals.hashRate > 0 ? (this.totals.power / (this.totals.hashRate / 1000)) : 0;
  }

  public getDeviceEfficiency(axe: any): number {
    const hashRate = axe?.hashRate || 0;
    const power = axe?.power || 0;
    if (axe?.power_fault || hashRate <= 0 || power <= 0) {
      return 0;
    }
    return power / (hashRate / 1000);
  }

  public getDvfsProfileLabel(profile?: number): string {
    switch (profile) {
      case 1: return 'Efficiency';
      case 2: return 'Balanced';
      case 3: return 'Performance';
      case 4: return 'Adaptive';
      default: return 'Manual';
    }
  }

  public getDvfsProfileBadgeClass(profile?: number): string {
    switch (profile) {
      case 1: return 'p-badge-success';
      case 2: return 'p-badge-info';
      case 3: return 'p-badge-warning';
      case 4: return 'p-badge-primary';
      default: return 'p-badge-secondary';
    }
  }

  public getPoolHealthBadgeClass(score?: number): string {
    const val = score ?? 100;
    if (val >= 80) {
      return 'p-badge-success';
    }
    if (val >= 50) {
      return 'p-badge-warning';
    }
    return 'p-badge-danger';
  }

  public getLearnedBoundsTooltip(axe: any): string {
    const parts: string[] = [];
    if ((axe?.adaptiveBestFreq ?? 0) > 0 && (axe?.adaptiveBestVcore ?? 0) > 0) {
      parts.push(`Safe Point: ${axe.adaptiveBestFreq} MHz @ ${axe.adaptiveBestVcore} mV`);
    }
    if ((axe?.learnedMaxFreq ?? 0) > 0) {
      parts.push(`Max Freq: ${axe.learnedMaxFreq} MHz`);
    }
    if ((axe?.learnedMinVcore ?? 0) > 0) {
      parts.push(`Min VCore: ${axe.learnedMinVcore} mV`);
    }
    if ((axe?.preWatchdogRecoveries ?? 0) > 0) {
      parts.push(`Pre-WD: ${axe.preWatchdogRecoveries}`);
    }
    return parts.length ? `Learned silicon bounds (${parts.join(', ')})` : '';
  }

  get deviceFamilies(): SwarmDevice[] {
    return this.filteredSwarm.filter(Boolean).filter((v, i, a) =>
      a.findIndex(({ deviceModel, ASICModel, asicCount }) =>
        v.deviceModel === deviceModel &&
        v.ASICModel === ASICModel &&
        v.asicCount === asicCount
      ) === i
    );
  }

  private fallbackDeviceModel(data: any): any {
    if (data.deviceModel && data.swarmColor && data.poolDifficulty && data.hashRate) return data;
    const deviceModel = data.deviceModel || this.deriveDeviceModel(data);
    const swarmColor = data.swarmColor || this.deriveSwarmColor(deviceModel);
    const poolDifficulty = data.poolDifficulty || data.stratumDiff;
    const hashRate = data.hashRate || data.hashRate_10m;
    return { ...data, deviceModel, swarmColor, poolDifficulty, hashRate };
  }

  private numerizeDeviceBestDiffs(info: ISystemInfo) {
    const parseAsNumber = (val: number | string): number => {
      return typeof val === 'string' ? this.parseSuffixString(val) : val;
    };

    return {
      bestDiff: parseAsNumber(info.bestDiff),
      bestSessionDiff: parseAsNumber(info.bestSessionDiff),
    };
  }

  private deriveDeviceModel(data: any): string {
    if (data.boardVersion && data.boardVersion.length > 1) {
      if (data.boardVersion[0] == "1" || data.boardVersion == "2.2") return "Max";
      if (data.boardVersion[0] == "2" || data.boardVersion == "0.11") return "Ultra";
      if (data.boardVersion[0] == "3") return "UltraHex";
      if (data.boardVersion[0] == "4") return "Supra";
      if (data.boardVersion[0] == "6") return "Gamma";
      if (data.boardVersion[0] == "8") return "GammaTurbo";
    }
    return 'Other';
  }

  private deriveSwarmColor(deviceModel: string): string {
    switch (deviceModel) {
      case 'Max':        return 'red';
      case 'Ultra':      return 'purple';
      case 'Supra':      return 'blue';
      case 'UltraHex':   return 'orange';
      case 'Gamma':      return 'green';
      case 'GammaTurbo': return 'cyan';
      default:           return 'gray';
    }
  }

  private mergeDeviceData(IP: string, existing: Partial<SwarmDevice>, info: any, asic: any): SwarmDevice {
    const merged: any = {
      IP,
      ...existing,
      power_fault: null,
      overheat_mode: null,
      isUsingFallbackStratum: null,
      blockFound: null,
      ...info,
      ...asic,
    };

    merged.deviceModel = merged.deviceModel || this.deriveDeviceModel(merged);
    merged.swarmColor = merged.swarmColor || this.deriveSwarmColor(merged.deviceModel);
    merged.asicCount = merged.asicCount || 1;

    merged.poolDifficulty = merged.poolDifficulty || info.stratumDiff;
    merged.hashRate = merged.hashRate || info.hashRate_10m;
    if (typeof merged.bestDiff === 'string') merged.bestDiff = this.parseSuffixString(merged.bestDiff);
    if (typeof merged.bestSessionDiff === 'string') merged.bestSessionDiff = this.parseSuffixString(merged.bestSessionDiff);

    return merged as SwarmDevice;
  }

  private parseSuffixString(input: string): number {
    input = input.trim();
    const value = parseFloat(input);
    const lastChar = input.charAt(input.length - 1).toUpperCase();

    const multipliers: Record<string, number> = {
      K: 1e3,
      M: 1e6,
      G: 1e9,
      T: 1e12,
      P: 1e15,
      E: 1e18,
    };

    const multiplier = multipliers[lastChar] ?? 1;

    return value * multiplier;
  }

  public stringifyDeviceLabel(data: any): string {
    const model = data.deviceModel || 'Other';
    const asicCountPart = data.asicCount > 1 ? data.asicCount + 'x ' : '';
    const asicModel = data.ASICModel || '';

    return model + ' (' + asicCountPart + asicModel + ')';
  };


  public toggleGridView(gridView: boolean): void {
    this.localStorageService.setBool(SWARM_GRID_VIEW, this.gridView = gridView);
  }

  get sortOptions() {
    return [
      { label: 'Hostname', value: { sortField: 'hostname', sortDirection: 'desc' } },
      { label: 'Hostname', value: { sortField: 'hostname', sortDirection: 'asc' } },
      { label: 'Address', value: { sortField: 'address', sortDirection: 'desc' } },
      { label: 'Address', value: { sortField: 'address', sortDirection: 'asc' } },
      { label: 'Hashrate', value: { sortField: 'hashRate', sortDirection: 'desc' } },
      { label: 'Hashrate', value: { sortField: 'hashRate', sortDirection: 'asc' } },
      { label: 'Efficiency', value: { sortField: 'efficiency', sortDirection: 'asc' } },
      { label: 'Efficiency', value: { sortField: 'efficiency', sortDirection: 'desc' } },
      { label: 'Shares', value: { sortField: 'sharesAccepted', sortDirection: 'desc' } },
      { label: 'Shares', value: { sortField: 'sharesAccepted', sortDirection: 'asc' } },
      { label: 'Best Diff', value: { sortField: 'bestDiff', sortDirection: 'desc' } },
      { label: 'Best Diff', value: { sortField: 'bestDiff', sortDirection: 'asc' } },
      { label: 'Uptime', value: { sortField: 'uptimeSeconds', sortDirection: 'desc' } },
      { label: 'Uptime', value: { sortField: 'uptimeSeconds', sortDirection: 'asc' } },
      { label: 'Power', value: { sortField: 'power', sortDirection: 'desc' } },
      { label: 'Power', value: { sortField: 'power', sortDirection: 'asc' } },
      { label: 'Temp', value: { sortField: 'temp', sortDirection: 'desc' } },
      { label: 'Temp', value: { sortField: 'temp', sortDirection: 'asc' } },
      { label: 'Pool Diff', value: { sortField: 'poolDifficulty', sortDirection: 'desc' } },
      { label: 'Pool Diff', value: { sortField: 'poolDifficulty', sortDirection: 'asc' } },
      { label: 'Version', value: { sortField: 'version', sortDirection: 'desc' } },
      { label: 'Version', value: { sortField: 'version', sortDirection: 'asc' } },
    ];
  }

  onSortChange(event: {value: {sortField: string; sortDirection: 'asc' | 'desc'}}) {
    const {sortField, sortDirection} = event.value;

    this.sortBy(sortField, sortDirection);
  }

  get filteredSwarm() {
    if (!this.filterText) {
      return this.swarm;
    }

    const filter = this.filterText.toLowerCase();
return this.swarm.filter(axe =>
      this.getDeviceDisplayName(axe).toLowerCase().includes(filter) ||
      (axe.ASICModel || '').toLowerCase().includes(filter) ||
      (axe.deviceModel || '').toLowerCase().includes(filter) ||
      (axe.address || '').toLowerCase().includes(filter)
    );
  }

  getDeviceNotification(axe: any): { color: string; msg: string } | undefined {
    const targetFreq = axe?.targetFrequency ?? axe?.frequency;
    switch (true) {
      case !!axe?.miningPaused:
        return { color: 'yellow', msg: 'Paused' };
      case axe?.overheat_mode === 1:
        return { color: 'red', msg: 'Overheated' };
      case !!axe?.power_fault:
        return { color: 'red', msg: 'Power Fault' };
      case axe?.throttleActive === 1:
        return { color: 'orange', msg: 'Thermal Throttling' };
      case !targetFreq || targetFreq < 400:
        return { color: 'orange', msg: 'Frequency Low' };
      case (axe?.watchdogResets ?? 0) > 0:
        return { color: 'orange', msg: 'Watchdog Resets' };
      case axe?.isUsingFallbackStratum === 1:
        return { color: 'orange', msg: 'Fallback Pool' };
      case !!axe?.showNewBlock:
        return { color: 'green', msg: 'Block found' };
      default:
        return undefined;
    }
  }

  isThisDevice(device: SwarmDevice): boolean {
    const hostname = window.location.hostname;
    
    if (device.address === hostname || device.connectionAddress === hostname) {
      return true;
    }
    
    if (this.currentDeviceIp !== null && device['ipv4'] === this.currentDeviceIp) {
      return true;
    }
    
    return false;
  }

  private getDeviceTargetUri(device: SwarmDevice): string {
    if (this.isThisDevice(device)) {
      return '';
    }
    const host = device.connectionAddress || device['ipv4'] || device.address;
    return `http://${host}`;
  }

  private extractWorkerBase(user?: string): string {
    if (!user) return '';
    const dotIndex = user.indexOf('.');
    return dotIndex === -1 ? user : user.slice(0, dotIndex);
  }

  private extractWorkerSuffix(user?: string): string {
    if (!user) return '';
    const dotIndex = user.indexOf('.');
    return dotIndex === -1 ? '' : user.slice(dotIndex);
  }

  public resolveTargetWorkerUser(
    sourceUser: string,
    peerHostname: string,
    peerExistingUser: string | undefined,
    mode: WorkerSuffixMode
  ): string {
    const base = this.extractWorkerBase(sourceUser);
    if (!base) {
      return sourceUser || '';
    }
    if (mode === 'auto_hostname') {
      const cleanHost = (peerHostname || '').replace(/\.local$/i, '').trim();
      return cleanHost ? `${base}.${cleanHost}` : base;
    }
    const existingSuffix = this.extractWorkerSuffix(peerExistingUser);
    return existingSuffix ? `${base}${existingSuffix}` : base;
  }

  public openSyncSettingsModal(): void {
    const localDevice = this.swarm.find(dev => this.isThisDevice(dev)) || null;
    this.syncSourceInfo = localDevice ? { ...localDevice } : null;
    this.syncGroups = { pool: true, dvfs: false, fan: false };
    this.syncWorkerSuffixMode = 'auto_hostname';
    this.syncStratumPassword = '';
    this.syncFallbackStratumPassword = '';
    this.syncRestartAfterSave = false;
    this.syncTargets = this.swarm
      .filter(dev => !this.isThisDevice(dev))
      .map(dev => ({
        device: dev,
        label: this.getDeviceDisplayName(dev),
        address: dev.connectionAddress || dev['ipv4'] || dev.address,
        selected: true,
        status: 'pending',
        message: 'Ready',
      }));
    this.syncDialogVisible = true;
    this.syncLoadingSource = true;

    this.systemService.getInfo().pipe(take(1)).subscribe({
      next: (info) => {
        this.syncSourceInfo = info;
        this.syncLoadingSource = false;
      },
      error: () => {
        this.syncLoadingSource = false;
      }
    });
  }

  public get hasSelectedSyncGroups(): boolean {
    return this.syncGroups.pool || this.syncGroups.dvfs || this.syncGroups.fan;
  }

  public get hasSelectedSyncTargets(): boolean {
    return this.syncTargets.some(t => t.selected);
  }

  public buildSyncPayload(
    source: any,
    peer: SwarmDevice,
    groups: FleetSyncGroups,
    suffixMode: WorkerSuffixMode,
    stratumPassword: string = '',
    fallbackStratumPassword: string = ''
  ): Record<string, any> {
    const payload: Record<string, any> = {};
    const peerHostname = String(peer['hostname'] || peer.displayName || peer.address || '');

    if (groups.pool) {
      if (source.stratumProtocol !== undefined) payload['stratumProtocol'] = source.stratumProtocol;
      if (source.stratumURL !== undefined) payload['stratumURL'] = source.stratumURL;
      if (source.stratumPort !== undefined) payload['stratumPort'] = source.stratumPort;
      if (source.stratumUser !== undefined) {
        payload['stratumUser'] = this.resolveTargetWorkerUser(
          source.stratumUser,
          peerHostname,
          peer['stratumUser'],
          suffixMode
        );
      }
      if (stratumPassword) payload['stratumPassword'] = stratumPassword;
      if (source.stratumSuggestedDifficulty !== undefined) payload['stratumSuggestedDifficulty'] = source.stratumSuggestedDifficulty;
      if (source.stratumExtranonceSubscribe !== undefined) payload['stratumExtranonceSubscribe'] = Boolean(source.stratumExtranonceSubscribe);
      if (source.stratumTLS !== undefined) payload['stratumTLS'] = source.stratumTLS;
      if (source.stratumCert !== undefined) payload['stratumCert'] = source.stratumCert;
      if (source.stratumV2ChannelType !== undefined) payload['stratumV2ChannelType'] = source.stratumV2ChannelType;
      if (source.stratumV2AuthorityPubkey !== undefined) payload['stratumV2AuthorityPubkey'] = source.stratumV2AuthorityPubkey;
      if (source.stratumDecodeCoinbase !== undefined) payload['stratumDecodeCoinbase'] = Boolean(source.stratumDecodeCoinbase);
      if (source.stratumCoinProfile !== undefined) payload['stratumCoinProfile'] = source.stratumCoinProfile;
      if (source.stratumSmartFailover !== undefined) payload['stratumSmartFailover'] = Boolean(source.stratumSmartFailover);

      if (source.fallbackStratumProtocol !== undefined) payload['fallbackStratumProtocol'] = source.fallbackStratumProtocol;
      if (source.fallbackStratumURL !== undefined) payload['fallbackStratumURL'] = source.fallbackStratumURL;
      if (source.fallbackStratumPort !== undefined) payload['fallbackStratumPort'] = source.fallbackStratumPort;
      if (source.fallbackStratumUser !== undefined) {
        payload['fallbackStratumUser'] = this.resolveTargetWorkerUser(
          source.fallbackStratumUser,
          peerHostname,
          peer['fallbackStratumUser'],
          suffixMode
        );
      }
      if (fallbackStratumPassword) payload['fallbackStratumPassword'] = fallbackStratumPassword;
      if (source.fallbackStratumSuggestedDifficulty !== undefined) payload['fallbackStratumSuggestedDifficulty'] = source.fallbackStratumSuggestedDifficulty;
      if (source.fallbackStratumExtranonceSubscribe !== undefined) payload['fallbackStratumExtranonceSubscribe'] = Boolean(source.fallbackStratumExtranonceSubscribe);
      if (source.fallbackStratumTLS !== undefined) payload['fallbackStratumTLS'] = source.fallbackStratumTLS;
      if (source.fallbackStratumCert !== undefined) payload['fallbackStratumCert'] = source.fallbackStratumCert;
      if (source.fallbackStratumV2ChannelType !== undefined) payload['fallbackStratumV2ChannelType'] = source.fallbackStratumV2ChannelType;
      if (source.fallbackStratumV2AuthorityPubkey !== undefined) payload['fallbackStratumV2AuthorityPubkey'] = source.fallbackStratumV2AuthorityPubkey;
      if (source.fallbackStratumDecodeCoinbase !== undefined) payload['fallbackStratumDecodeCoinbase'] = Boolean(source.fallbackStratumDecodeCoinbase);
      if (source.fallbackStratumCoinProfile !== undefined) payload['fallbackStratumCoinProfile'] = source.fallbackStratumCoinProfile;
    }

    if (groups.dvfs) {
      if (source.dvfsProfile !== undefined) payload['dvfsProfile'] = source.dvfsProfile;
      const freq = source.targetFrequency ?? source.frequency;
      if (freq !== undefined) payload['frequency'] = freq;
      const vcore = source.targetVoltage ?? source.coreVoltage;
      if (vcore !== undefined) payload['coreVoltage'] = vcore;
      if (source.overclockEnabled !== undefined) payload['overclockEnabled'] = source.overclockEnabled ? 1 : 0;
    }

    if (groups.fan) {
      if (source.autofanspeed !== undefined) payload['autofanspeed'] = source.autofanspeed ? 1 : 0;
      if (source.temptarget !== undefined) payload['temptarget'] = source.temptarget;
      if (source.minFanSpeed !== undefined) payload['minFanSpeed'] = source.minFanSpeed;
      if (source.manualFanSpeed !== undefined) payload['manualFanSpeed'] = source.manualFanSpeed;
    }

    delete payload['hostname'];
    return payload;
  }

  public async executeFleetSync(): Promise<void> {
    if (!this.syncSourceInfo || !this.hasSelectedSyncGroups || !this.hasSelectedSyncTargets || this.isSyncingFleet) {
      return;
    }

    this.isSyncingFleet = true;
    let successCount = 0;
    let errorCount = 0;

    for (const target of this.syncTargets) {
      if (!target.selected) {
        continue;
      }

      target.status = 'syncing';
      target.message = 'Applying settings...';

      const payload = this.buildSyncPayload(
        this.syncSourceInfo,
        target.device,
        this.syncGroups,
        this.syncWorkerSuffixMode,
        this.syncStratumPassword.trim(),
        this.syncFallbackStratumPassword.trim()
      );
      const uri = `http://${target.address}`;

      try {
        await lastValueFrom(this.systemService.updateSystem(uri, payload));
        if (this.syncRestartAfterSave) {
          target.status = 'restarting';
          target.message = 'Restarting peer...';
          try {
            await lastValueFrom(this.systemService.restart(uri));
          } catch (restartErr: any) {
            if (restartErr?.status !== 0) {
              throw restartErr;
            }
          }
          target.message = 'Synced & restarting';
        } else {
          target.message = 'Settings synced';
        }
        target.status = 'done';
        successCount++;
      } catch (err: any) {
        target.status = 'error';
        target.message = err?.error?.message || err?.message || 'Failed to sync settings';
        errorCount++;
      }
    }

    this.isSyncingFleet = false;
    if (errorCount === 0 && successCount > 0) {
      this.toastr.success(`Synced settings to ${successCount} peer(s)`);
    } else if (successCount > 0) {
      this.toastr.warning(`Synced ${successCount} peer(s), ${errorCount} failed`);
    } else if (errorCount > 0) {
      this.toastr.error(`Fleet sync failed for ${errorCount} peer(s)`);
    }
    this.refreshList(false);
  }

  public orderFleetOtaTargets(targets: FleetOtaItemStatus[]): FleetOtaItemStatus[] {
    const remote = targets.filter(item => !item.isLocal);
    const local = targets.filter(item => item.isLocal);
    return [...remote, ...local];
  }

  public openFleetOtaModal(): void {
    this.otaWwwFile = null;
    this.otaFirmwareFile = null;
    const rawTargets: FleetOtaItemStatus[] = this.swarm.map(dev => {
      const isLocal = this.isThisDevice(dev);
      return {
        device: dev,
        label: this.getDeviceDisplayName(dev),
        address: dev.connectionAddress || dev['ipv4'] || dev.address,
        isLocal,
        selected: true,
        status: 'pending',
        progress: 0,
        message: isLocal ? 'Queued last (local host)' : 'Queued',
      };
    });
    this.otaTargets = this.orderFleetOtaTargets(rawTargets);
    this.otaDialogVisible = true;
  }

  public onFleetOtaFileSelected(event: Event, kind: 'www' | 'firmware'): void {
    const input = event.target as HTMLInputElement;
    const file = input.files && input.files.length > 0 ? input.files[0] : null;
    if (kind === 'www') {
      this.otaWwwFile = file;
    } else {
      this.otaFirmwareFile = file;
    }
  }

  public get hasSelectedOtaTargets(): boolean {
    return this.otaTargets.some(t => t.selected);
  }

  public get canStartFleetOta(): boolean {
    return !this.isRunningFleetOta && this.hasSelectedOtaTargets && (!!this.otaWwwFile || !!this.otaFirmwareFile);
  }

  private uploadOtaArtifact(
    file: File,
    uri: string,
    kind: 'www' | 'firmware',
    target: FleetOtaItemStatus
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const obs$ = kind === 'www'
        ? this.systemService.performWWWOTAUpdate(file, uri)
        : this.systemService.performOTAUpdate(file, uri);

      obs$.subscribe({
        next: (event) => {
          if (event.type === HttpEventType.UploadProgress && event.total) {
            target.progress = Math.round((100 * event.loaded) / event.total);
          } else if (event.type === HttpEventType.Response) {
            target.progress = 100;
            resolve();
          }
        },
        error: (err: HttpErrorResponse) => {
          if (kind === 'firmware' && target.progress >= 100 && err?.status === 0) {
            resolve();
            return;
          }
          reject(err);
        }
      });
    });
  }

  public async executeFleetOta(): Promise<void> {
    if (!this.canStartFleetOta) {
      return;
    }

    this.isRunningFleetOta = true;
    this.otaTargets = this.orderFleetOtaTargets(this.otaTargets);

    let successCount = 0;
    let errorCount = 0;

    for (const target of this.otaTargets) {
      if (!target.selected) {
        continue;
      }

      const uri = this.getDeviceTargetUri(target.device);
      target.progress = 0;

      try {
        if (this.otaWwwFile) {
          target.status = 'uploading_www';
          target.message = 'Uploading www.bin...';
          await this.uploadOtaArtifact(this.otaWwwFile, uri, 'www', target);
        }

        if (this.otaFirmwareFile) {
          target.progress = 0;
          target.status = 'uploading_fw';
          target.message = 'Uploading esp-miner.bin...';
          await this.uploadOtaArtifact(this.otaFirmwareFile, uri, 'firmware', target);
          target.status = 'rebooting';
          target.message = target.isLocal ? 'Rebooting local host...' : 'Done / Rebooting';
        } else {
          target.status = 'done';
          target.message = 'WWW updated';
        }
        successCount++;
      } catch (err: any) {
        target.status = 'error';
        target.message = err?.status === 0
          ? 'Connection/CORS error (update peer locally once if on older firmware)'
          : (err?.error || err?.message || 'OTA upload failed');
        errorCount++;
      }
    }

    this.isRunningFleetOta = false;
    if (errorCount === 0 && successCount > 0) {
      this.toastr.success(`Fleet OTA finished for ${successCount} device(s)`);
    } else if (successCount > 0) {
      this.toastr.warning(`Fleet OTA finished: ${successCount} succeeded, ${errorCount} failed`);
    } else if (errorCount > 0) {
      this.toastr.error(`Fleet OTA failed for ${errorCount} device(s)`);
    }
  }
}
